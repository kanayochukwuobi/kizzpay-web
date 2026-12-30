import test from "node:test";import assert from "node:assert/strict";
import {ADMIN_READ_ACCESS_ACTIONS,ADMIN_READ_ACCESS_RETENTION_MS,createAdminReadAccessMiddleware,createAdminReadAccessRecorder} from "../src/adminReadAccessAudit.js";
const time=Date.parse("2026-12-30T14:00:00.000Z");
test("records allow-listed admin reads using verified UID and fixed metadata",async()=>{
 const events=[],record=createAdminReadAccessRecorder({writeEvent:async e=>events.push(e),clock:()=>time});
 const id=await record({firebaseUser:{uid:"verified-admin-uid"},query:{cursor:"secret",reference:"private-reference"},ip:"203.0.113.10",headers:{"user-agent":"private browser"}},"payment_reconciliation_page");
 assert.equal(events.length,1);assert.equal(id,events[0].eventId);assert.equal(events[0].actorUid,"verified-admin-uid");assert.equal(events[0].resourceType,"walletPayments");assert.equal(events[0].path,"/api/admin/payment-reconciliation/page");assert.equal(events[0].expiresAt.getTime()-time,ADMIN_READ_ACCESS_RETENTION_MS);
 const json=JSON.stringify(events[0]);for(const v of ["private-reference","secret","203.0.113.10","private browser"])assert.equal(json.includes(v),false);
});
test("rejects arbitrary actions and missing verified actors",async()=>{
 const record=createAdminReadAccessRecorder({writeEvent:async()=>{}});await assert.rejects(()=>record({firebaseUser:{uid:"admin"}},"arbitrary"));await assert.rejects(()=>record({},"payment_reconciliation_page"),/verified Firebase UID/);assert.throws(()=>createAdminReadAccessMiddleware({recordReadAccess:record,action:"arbitrary"}),/allow-listed/);
});
test("retries with one stable event ID",async()=>{
 const ids=[];let n=0;const record=createAdminReadAccessRecorder({maxWriteAttempts:3,retryDelay:async()=>{},clock:()=>time,writeEvent:async e=>{n++;ids.push(e.eventId);if(n<3)throw Object.assign(new Error("private"),{code:"unavailable"});}});
 await record({firebaseUser:{uid:"admin"}},"security_events_page");assert.equal(n,3);assert.equal(new Set(ids).size,1);
});
test("exhausted retries reject so route middleware can fail closed",async()=>{
 let n=0;const record=createAdminReadAccessRecorder({maxWriteAttempts:2,retryDelay:async()=>{},clock:()=>time,writeEvent:async()=>{n++;throw Object.assign(new Error("private"),{code:"unavailable"});}});
 await assert.rejects(()=>record({firebaseUser:{uid:"admin"}},"admin_withdrawals_page"),{code:"unavailable"});assert.equal(n,2);
});
test("middleware blocks the protected read when the audit writer fails",async()=>{
 const middleware=createAdminReadAccessMiddleware({
  action:"payment_reconciliation_page",
  recordReadAccess:async()=>{throw Object.assign(new Error("private storage detail"),{code:"unavailable"});},
 });
 let nextCalled=false,status=0,body=null;
 const response={
  status(code){status=code;return this;},
  set(){return this;},
  json(value){body=value;return this;},
 };
 await middleware({firebaseUser:{uid:"trusted-admin"}},response,()=>{nextCalled=true;});
 assert.equal(status,503);assert.equal(nextCalled,false);
 assert.match(body.error,/access audit could not be recorded/);
});
test("registry fixes seventeen action/resource mappings",()=>assert.equal(Object.keys(ADMIN_READ_ACCESS_ACTIONS).length,17));
