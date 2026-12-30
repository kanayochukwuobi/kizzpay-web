"use client";
import AppLoading from "@/components/AppLoading";
import {useCallback,useEffect,useState} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {ArrowLeft,ClipboardList,RefreshCw,ShieldCheck} from "lucide-react";
import {useAuth} from "@/components/AuthProvider";
type EventItem={id:string;action:string;resourceType:string;actorUid:string;occurredAt:string};
type Page={events:EventItem[];hasMore:boolean;nextCursor:string|null;pageSize:number;retentionDays:number};
const apiBase=process.env.NEXT_PUBLIC_API_URL||"http://localhost:5000";
function label(v:string){return v.replaceAll("_"," ");}
function timeLabel(v:string){const d=new Date(v);return Number.isNaN(d.getTime())?"Time unavailable":d.toLocaleString("en-NG");}
export default function AdminReadAccessAuditPage(){
 const {user,loading}=useAuth();const router=useRouter();
 const [checking,setChecking]=useState(true),[desktop,setDesktop]=useState(true),[events,setEvents]=useState<EventItem[]>([]);
 const [nextCursor,setNextCursor]=useState<string|null>(null),[hasMore,setHasMore]=useState(false),[retentionDays,setRetentionDays]=useState(90),[busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>{const update=()=>setDesktop(window.matchMedia("(min-width: 1024px)").matches);update();window.addEventListener("resize",update);return()=>window.removeEventListener("resize",update);},[]);
 const requestPage=useCallback(async(cursor?:string):Promise<Page>=>{
  if(!user)throw new Error("Your super-admin session has expired. Sign in again.");
  const token=await user.getIdToken(),query=cursor?"?cursor="+encodeURIComponent(cursor):"";
  const response=await fetch(apiBase+"/api/admin/read-access-audit/page"+query,{headers:{Authorization:"Bearer "+token},cache:"no-store"});
  const result=await response.json().catch(()=>({}));
  if(response.status===401){router.replace("/admin/login");throw new Error("Your administrator session has expired. Sign in again.");}
  if(response.status===403){router.replace("/admin");throw new Error("This audit is restricted to the configured super administrator.");}
  if(!response.ok)throw new Error(result.error||"Administrator read-access audit could not be loaded.");
  return result as Page;
 },[user,router]);
 const loadFirstPage=useCallback(async()=>{setBusy(true);setError("");try{const r=await requestPage();setEvents(Array.isArray(r.events)?r.events:[]);setNextCursor(typeof r.nextCursor==="string"?r.nextCursor:null);setHasMore(r.hasMore===true);setRetentionDays(Number.isInteger(r.retentionDays)?r.retentionDays:90);}catch(e){setError(e instanceof Error?e.message:"The access audit could not be loaded.");}finally{setBusy(false);}},[requestPage]);
 const loadMore=useCallback(async()=>{if(!nextCursor||busy)return;setBusy(true);setError("");try{const r=await requestPage(nextCursor),incoming=Array.isArray(r.events)?r.events:[];setEvents(current=>{const ids=new Set(current.map(x=>x.id));return [...current,...incoming.filter(x=>!ids.has(x.id))];});setNextCursor(typeof r.nextCursor==="string"?r.nextCursor:null);setHasMore(r.hasMore===true);}catch(e){setError(e instanceof Error?e.message:"Older access records could not be loaded.");}finally{setBusy(false);}},[nextCursor,busy,requestPage]);
 useEffect(()=>{if(loading)return;if(!user){router.replace("/admin/login");setChecking(false);return;}let cancelled=false;async function load(){await loadFirstPage();if(!cancelled)setChecking(false);}void load();return()=>{cancelled=true;};},[user,loading,router,loadFirstPage]);
 if(loading||checking)return <AppLoading message="Verifying super-administrator access..."/>;
 if(!desktop)return <main className="kp-portal-loading"><ShieldCheck size={25}/><h2>Desktop access required</h2><p>Administrator read-access records are restricted to the super-admin desktop review portal.</p><Link href="/admin">Return to admin overview</Link></main>;
 return <main className="kp-portal-subpage">
  <header className="kp-portal-sub-topbar"><Link href="/admin"><ArrowLeft size={18}/> Admin overview</Link><span><ShieldCheck size={17}/> Super admin · Read-only</span></header>
  <div className="kp-portal-sub-content">
   <div className="kp-portal-sub-heading"><div><span className="kp-portal-kicker">PRIVACY · ADMIN ACCESS AUDIT</span><h1>Administrator read access</h1><p>Review authenticated access to payment reconciliation, funding requests, webhook events, withdrawals, transfer approvals, reversal cases, internal platform thresholds, private service-product configuration, catalogue settings and audit records.</p></div><button type="button" className="kp-portal-secondary" onClick={()=>void loadFirstPage()} disabled={busy}><RefreshCw size={16}/>{busy?"Refreshing...":"Refresh audit"}</button></div>
   {error&&<p className="kp-portal-feedback" role="alert">{error}</p>}
   <section className="kp-portal-panel"><div className="kp-portal-panel-heading"><div><h2><ClipboardList size={18}/> Recent authorized reads</h2><p>Newest first · 50 per page · {retentionDays}-day retention policy.</p></div></div>
    {events.length===0?<p className="kp-portal-empty">{error?"Access events could not be loaded. Resolve the issue above and refresh.":"No administrator read-access events have been recorded."}</p>:events.map(e=><article className="kp-portal-promo-row" key={e.id}><div className="kp-portal-promo-placeholder"><ShieldCheck size={20}/></div><div className="kp-portal-promo-copy"><b>{label(e.action)}</b><span>Resource: {e.resourceType}</span><span>Account UID: {e.actorUid}</span><span>Time: {timeLabel(e.occurredAt)}</span><span>Audit event: {e.id}</span></div><span className="kp-portal-status">Authorized</span></article>)}
    {hasMore&&<div style={{display:"flex",justifyContent:"center",paddingTop:16}}><button type="button" className="kp-portal-secondary" onClick={()=>void loadMore()} disabled={busy}>{busy?"Loading...":"Load older events"}</button></div>}
   </section>
   <section className="kp-portal-notice"><span><ShieldCheck size={19}/></span><div><b>Privacy and retention</b><p>Events record only verified Firebase UID, fixed action/resource classification and timestamp. They exclude references, request bodies, cursors, bank details, provider payloads, IP addresses and browser details. The declared {retentionDays}-day TTL policy has not been deployed or verified. The audit viewer itself is excluded to avoid recursive entries; failed authentication/authorization is retained by the existing Security activity log.</p></div></section>
  </div>
 </main>;
}
