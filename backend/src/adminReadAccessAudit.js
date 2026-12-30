import { randomUUID } from "node:crypto";
export const ADMIN_READ_ACCESS_RETENTION_DAYS = 90;
export const ADMIN_READ_ACCESS_RETENTION_MS = ADMIN_READ_ACCESS_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const ADMIN_READ_ACCESS_ACTIONS = Object.freeze({
 payment_reconciliation_page:{resourceType:"walletPayments",path:"/api/admin/payment-reconciliation/page"},
 funding_requests_reconciliation_page:{resourceType:"walletFundingRequests",path:"/api/admin/payment-reconciliation/funding-requests/page"},
 webhook_events_reconciliation_page:{resourceType:"paystackWebhookEvents",path:"/api/admin/payment-reconciliation/webhook-events/page"},
 admin_audit_outbox_page:{resourceType:"adminAuditOutbox",path:"/api/admin/audit-outbox/page"},
 security_events_page:{resourceType:"securityEvents",path:"/api/admin/security-events/page"},
 withdrawal_reversal_cases_page:{resourceType:"withdrawalReversalCases",path:"/api/admin/withdrawal-reversal-cases/page"},
 paystack_transfer_attempts_page:{resourceType:"paystackTransferAttempts",path:"/api/admin/paystack-transfer-attempts/page"},
 admin_withdrawals_page:{resourceType:"withdrawalRequests",path:"/api/admin/withdrawals"},
 paystack_transfer_approvals_page:{resourceType:"withdrawalRequests",path:"/api/admin/paystack-transfer-approvals"},
 admin_platform_feature_settings_page:{resourceType:"platformSettings",path:"/api/admin/platform/features"},
 admin_service_products_page:{resourceType:"serviceProducts",path:"/api/admin/service-products"},
 admin_airtime_networks_page:{resourceType:"airtimeNetworks",path:"/api/admin/airtime-networks/page"},
 admin_data_plans_page:{resourceType:"dataPlans",path:"/api/admin/data-plans"},
 admin_games_page:{resourceType:"games",path:"/api/admin/games/page"},
 admin_game_packs_page:{resourceType:"gamePacks",path:"/api/admin/game-packs/page"},
 admin_promotions_page:{resourceType:"promotions",path:"/api/admin/promotions/page"},
 admin_service_catalogue_page:{resourceType:"serviceCatalog",path:"/api/admin/services/page"},
});
const MAX_WRITE_ATTEMPTS=3;
export function createAdminReadAccessRecorder({writeEvent,clock=Date.now,maxWriteAttempts=MAX_WRITE_ATTEMPTS,retryDelay=(ms)=>new Promise(resolve=>setTimeout(resolve,ms))}){
 if(typeof writeEvent!=="function"||typeof clock!=="function"||!Number.isInteger(maxWriteAttempts)||maxWriteAttempts<1||maxWriteAttempts>5||typeof retryDelay!=="function")throw new TypeError("Admin read access audit configuration is invalid.");
 return async function recordAdminReadAccess(req,action){
  const definition=ADMIN_READ_ACCESS_ACTIONS[action];if(!definition)throw new TypeError("The administrator read action is not allow-listed.");
  const actorUid=typeof req?.firebaseUser?.uid==="string"&&req.firebaseUser.uid.trim().length>0&&req.firebaseUser.uid.length<=128?req.firebaseUser.uid.trim():null;
  if(!actorUid)throw new TypeError("A verified Firebase UID is required for administrator read auditing.");
  const now=clock();if(!Number.isFinite(now)||now<0)throw new TypeError("Admin read access audit clock is invalid.");
  const occurredAt=new Date(now).toISOString();
  const event=Object.freeze({schemaVersion:1,eventId:randomUUID(),action,resourceType:definition.resourceType,method:"GET",path:definition.path,actorUid,occurredAt,expiresAt:new Date(now+ADMIN_READ_ACCESS_RETENTION_MS)});
  let lastError;
  for(let attempt=1;attempt<=maxWriteAttempts;attempt+=1){try{await writeEvent(event);return event.eventId;}catch(error){lastError=error;if(attempt<maxWriteAttempts)await retryDelay(Math.min(1000,100*(2**(attempt-1))));}}
  throw lastError||new Error("Admin read access audit write failed.");
 };
}
export function createAdminReadAccessMiddleware({recordReadAccess,action}){
 if(typeof recordReadAccess!=="function"||!ADMIN_READ_ACCESS_ACTIONS[action])throw new TypeError("An allow-listed administrator read action and recorder are required.");
 return async function requireAuditedAdminRead(req,res,next){
  try{await recordReadAccess(req,action);return next();}
  catch(error){console.error("Administrator read access audit could not be persisted:",error?.code||"write_failed");return res.status(503).set("Cache-Control","no-store").json({error:"This administrator record is temporarily unavailable because its access audit could not be recorded."});}
 };
}
