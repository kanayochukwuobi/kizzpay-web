import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createPromotionAdminRouter } from "../src/promotionAdminRoutes.js";
import { createAdminAuditRecorder } from "../src/adminAuditRecorder.js";

async function withApi(run, {
  authorized = true,
  actorUid = "admin-1",
  failOutbox = false,
  retry = false,
} = {}) {
  const records = new Map();
  const audit = new Map();
  const callbackAuditIds = [];
  const legacy = [];
  let sequence = 0;
  let retryOnce = retry;
  const makeRef = (collection, id) => ({ collection, id, path: collection + "/" + id });
  const db = {
    collection(name) {
      assert.ok(["promotions", "adminAuditOutbox"].includes(name));
      return { doc(id) {
        return makeRef(name, id || (name === "promotions" ? "promotion-" + (++sequence) : "missing-id"));
      } };
    },
    async runTransaction(callback) {
      const staged = [];
      const tx = {
        async get(ref) {
          const source = ref.collection === "promotions" ? records : audit;
          return { exists: source.has(ref.id), data: () => source.get(ref.id) };
        },
        create(ref, data) {
          if (ref.collection === "adminAuditOutbox") {
            callbackAuditIds.push(ref.id);
            if (failOutbox) throw new Error("synthetic audit create failure");
          }
          staged.push({ type: "create", ref, data: { ...data } });
        },
        set(ref, data, options) {
          staged.push({ type: "set", ref, data: { ...data }, merge: options?.merge === true });
        },
        delete(ref) { staged.push({ type: "delete", ref }); },
      };
      let result;
      for (let attempt=0;attempt<3;attempt+=1) {
        const stagedAttempt = [];
        const txAttempt = {
          ...tx,
          create(ref,data) {
            if (ref.collection==="adminAuditOutbox") {
              callbackAuditIds.push(ref.id);
              if (failOutbox) throw new Error("synthetic audit create failure");
            }
            stagedAttempt.push({type:"create",ref,data:{...data}});
          },
          set(ref,data,options) { stagedAttempt.push({type:"set",ref,data:{...data},merge:options?.merge===true}); },
          delete(ref) { stagedAttempt.push({type:"delete",ref}); },
        };
        result = await callback(txAttempt);
        if (retryOnce) { retryOnce=false; continue; }
        for (const op of stagedAttempt) {
          const source = op.ref.collection === "promotions" ? records : audit;
          if (op.type === "create" && source.has(op.ref.id)) {
            const error = new Error("already exists"); error.code=6; throw error;
          }
        }
        // Apply to copies so a failure never leaves a partially committed fixture.
        const nextRecords = new Map(records);
        const nextAudit = new Map(audit);
        for (const op of stagedAttempt) {
          const source = op.ref.collection === "promotions" ? nextRecords : nextAudit;
          if (op.type === "create") source.set(op.ref.id, op.data);
          else if (op.type === "delete") source.delete(op.ref.id);
          else source.set(op.ref.id, op.merge ? { ...(source.get(op.ref.id)||{}), ...op.data } : op.data);
        }
        records.clear(); for (const [id,value] of nextRecords) records.set(id,value);
        audit.clear(); for (const [id,value] of nextAudit) audit.set(id,value);
        return result;
      }
      throw new Error("synthetic transaction retry limit exceeded");
    },
  };

  const app = express(); app.use(express.json());
  app.use("/api", (req,_res,next)=>{ if (authorized) req.firebaseUser={uid:actorUid}; next(); });
  app.use("/api", createAdminAuditRecorder({writeEvent:async event=>{legacy.push(event);},retryDelay:async()=>{}}));
  app.use("/api/admin/promotions", createPromotionAdminRouter({
    getDb:()=>db,
    requireFirebaseAuth:(_req,res,next)=>authorized?next():res.status(401).json({error:"Authentication required."}),
    requireAdmin:(_req,_res,next)=>next(),
  }));
  const server = createServer(app);
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try { await run("http://127.0.0.1:"+server.address().port,{records,audit,callbackAuditIds,legacy}); }
  finally { await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())); }
}

const promotion = {
  label:"KIZZPAY OFFER", title:"Welcome", description:"Introductory offer",
  action:"Explore", imageUrl:"https://example.com/promo.png", linkUrl:"https://example.com/offer",
  placement:"dashboard", order:1, active:false,
};

test("promotion create, update, activate and delete each commit a matching outbox event", async () => {
  await withApi(async (base,state)=>{
    const created=await fetch(base+"/api/admin/promotions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(promotion)});
    assert.equal(created.status,201);
    const id=(await created.json()).id;
    const updated=await fetch(base+"/api/admin/promotions/"+id,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({...promotion,title:"Updated offer"})});
    assert.equal(updated.status,200);
    assert.equal(state.records.get(id).title,"Updated offer");
    const toggled=await fetch(base+"/api/admin/promotions/"+id+"/active",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({active:true})});
    assert.equal(toggled.status,200);
    assert.equal(state.records.get(id).active,true);
    const removed=await fetch(base+"/api/admin/promotions/"+id,{method:"DELETE"});
    assert.equal(removed.status,200);
    assert.equal(state.records.size,0);
    assert.equal(state.audit.size,4);
    assert.deepEqual([...state.audit.values()].map(e=>e.action).sort(),[
      "promotion_active_changed","promotion_created","promotion_deleted","promotion_updated",
    ]);
    const createEvent=[...state.audit.values()].find(e=>e.action==="promotion_created");
    assert.equal(createEvent.actorUid,"admin-1");
    assert.equal(createEvent.resourceId,id);
    assert.equal(JSON.stringify(createEvent).includes("Updated offer"),false);
    assert.equal(state.legacy.length,0);
  });
});

test("promotion mutation rolls back if the audit outbox write fails", async()=>{
  await withApi(async(base,state)=>{
    const response=await fetch(base+"/api/admin/promotions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(promotion)});
    assert.equal(response.status,500);
    assert.equal(state.records.size,0);
    assert.equal(state.audit.size,0);
  },{failOutbox:true});
});

test("transaction callback retries reuse the same promotion audit event ID", async()=>{
  await withApi(async(base,state)=>{
    const response=await fetch(base+"/api/admin/promotions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(promotion)});
    assert.equal(response.status,201);
    assert.equal(state.callbackAuditIds.length,2);
    assert.equal(state.callbackAuditIds[0],state.callbackAuditIds[1]);
    assert.equal(state.audit.size,1);
  },{retry:true});
});

test("promotion API keeps URL and placement validation and fails closed for missing records", async()=>{
  await withApi(async(base)=>{
    const unsafe=await fetch(base+"/api/admin/promotions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...promotion,linkUrl:"javascript:alert(1)"})});
    assert.equal(unsafe.status,400);
    const placement=await fetch(base+"/api/admin/promotions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...promotion,placement:"unknown"})});
    assert.equal(placement.status,400);
    const missing=await fetch(base+"/api/admin/promotions/missing",{method:"DELETE"});
    assert.equal(missing.status,404);
  });
});

test("promotion API accepts the Fund Wallet placement and requires authentication",async()=>{
  await withApi(async(base)=>{
    const fund=await fetch(base+"/api/admin/promotions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...promotion,placement:"fund_wallet"})});
    assert.equal(fund.status,201);
  });
  await withApi(async(base)=>{
    const response=await fetch(base+"/api/admin/promotions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(promotion)});
    assert.equal(response.status,401);
  },{authorized:false});
});
