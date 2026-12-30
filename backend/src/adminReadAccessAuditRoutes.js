import express from "express";
import {createDataPlanCursorCodec} from "./dataPlanCursor.js";
import {ADMIN_READ_ACCESS_ACTIONS,ADMIN_READ_ACCESS_RETENTION_DAYS,ADMIN_READ_ACCESS_RETENTION_MS} from "./adminReadAccessAudit.js";
const PAGE_SIZE=50,CURSOR_SCOPE={networkId:"admin_read_access_events",category:"admin_read_access_audit"};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_KEYS=new Set(["schemaVersion","eventId","action","resourceType","method","path","actorUid","occurredAt","expiresAt"]);
function canonicalIso(v){if(typeof v!=="string"||!Number.isFinite(Date.parse(v)))return null;try{return new Date(v).toISOString()===v?v:null;}catch{return null;}}
function millis(v){try{if(v instanceof Date)return v.getTime();if(typeof v?.toDate==="function")return v.toDate().getTime();if(typeof v?.toMillis==="function")return v.toMillis();return NaN;}catch{return NaN;}}
function safeEvent(doc){
 const d=doc?.data&&typeof doc.data==="object"?doc.data:{},def=ADMIN_READ_ACCESS_ACTIONS[d.action],time=canonicalIso(d.occurredAt),expiry=millis(d.expiresAt);
 if(!UUID.test(doc?.id||"")||Object.keys(d).some(k=>!ALLOWED_KEYS.has(k))||d.schemaVersion!==1||d.eventId!==doc.id||!def||d.resourceType!==def.resourceType||d.path!==def.path||d.method!=="GET"||typeof d.actorUid!=="string"||!d.actorUid.trim()||d.actorUid.length>128||!time||!Number.isFinite(expiry)||expiry!==Date.parse(time)+ADMIN_READ_ACCESS_RETENTION_MS)return null;
 return Object.freeze({id:doc.id,action:d.action,resourceType:d.resourceType,actorUid:d.actorUid,occurredAt:time});
}
export function createAdminReadAccessAuditRouter({readCollectionPage,requireFirebaseAuth,requireSuperAdmin,cursorSecret,pageSize=PAGE_SIZE}){
 if(typeof readCollectionPage!=="function"||typeof requireFirebaseAuth!=="function"||typeof requireSuperAdmin!=="function")throw new TypeError("Administrator read access audit requires a page reader and super-administrator authorization.");
 if(!Number.isInteger(pageSize)||pageSize<1||pageSize>100)throw new TypeError("Administrator read access audit page size must be between 1 and 100.");
 const codec=typeof cursorSecret==="string"&&Buffer.byteLength(cursorSecret,"utf8")>=32?createDataPlanCursorCodec({secret:cursorSecret}):null,router=express.Router();
 // Excluded from self-auditing to avoid recursive entries.
 router.get("/admin/read-access-audit/page",requireFirebaseAuth,requireSuperAdmin,async(req,res)=>{
  if(!codec)return res.status(503).set("Cache-Control","no-store").json({error:"Administrator read access audit pagination is not configured."});
  const token=req.query.cursor===undefined?"":String(req.query.cursor);let startAfter=[];
  if(token){const decoded=codec.decode(token,CURSOR_SCOPE);if(!decoded.ok)return res.status(400).set("Cache-Control","no-store").json({error:"The administrator read audit cursor is invalid or expired. Reload the log."});const time=canonicalIso(decoded.values[0]),id=decoded.values[1];if(!time||!UUID.test(id||""))return res.status(400).set("Cache-Control","no-store").json({error:"The administrator read audit cursor is invalid or expired. Reload the log."});startAfter=[time,id];}
  try{
   const page=await readCollectionPage("adminReadAccessEvents",{filters:[],orderBy:[{field:"occurredAt",direction:"desc"},{field:"__name__",direction:"desc"}],limit:pageSize,startAfter});
   const events=(Array.isArray(page.documents)?page.documents:[]).map(safeEvent);if(events.some(e=>e===null))throw new TypeError("The administrator read audit contains an invalid record.");
   let nextCursor=null;if(page.hasMore===true){const time=Array.isArray(page.nextCursor)?canonicalIso(page.nextCursor[0]):null,id=Array.isArray(page.nextCursor)?page.nextCursor[1]:null;if(!time||!UUID.test(id||""))throw new TypeError("The administrator read audit returned an invalid cursor.");nextCursor=codec.encode({...CURSOR_SCOPE,values:[time,id]});}
   return res.set("Cache-Control","no-store").json({events,hasMore:page.hasMore===true,nextCursor,pageSize,retentionDays:ADMIN_READ_ACCESS_RETENTION_DAYS});
  }catch(error){console.error("Administrator read access audit page read failed:",error?.code||"read_failed");return res.status(503).set("Cache-Control","no-store").json({error:"Administrator read access audit is temporarily unavailable."});}
 });
 return router;
}
