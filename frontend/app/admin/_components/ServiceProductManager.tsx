"use client";

import AppLoading from "@/components/AppLoading";
import {useCallback,useEffect,useState,type FormEvent} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {doc,getDoc} from "firebase/firestore";
import {signOut} from "firebase/auth";
import {ArrowLeft,Save,ShieldCheck,Trash2,X,Package} from "lucide-react";
import {auth,db} from "@/lib/firebase";
import {useAuth} from "@/components/AuthProvider";
type Kind="gift_cards"|"foreign_numbers"|"cable_tv"|"electricity";
type Item={id:string;service:Kind;name:string;description:string;imageUrl:string;category:string;price:number;currency:string;metadata:string;sortOrder:number;active:boolean};
const kinds:{value:Kind;label:string}[]=[{value:"gift_cards",label:"Gift Cards"},{value:"foreign_numbers",label:"Foreign Numbers"},{value:"cable_tv",label:"Cable TV"},{value:"electricity",label:"Electricity"}];
const blank={service:"gift_cards" as Kind,name:"",description:"",imageUrl:"",category:"",price:0,currency:"NGN",metadata:"",sortOrder:0,active:false};
export default function AdminServiceProductsPage({ serviceKind }: { serviceKind: Kind }){
 const {user,loading}=useAuth();const router=useRouter();const [checking,setChecking]=useState(true);const [authorized,setAuthorized]=useState(false);const [items,setItems]=useState<Item[]>([]);const [form,setForm]=useState(blank);const [editing,setEditing]=useState<string|null>(null);const [notice,setNotice]=useState("");const [saving,setSaving]=useState(false);const [nextCursor,setNextCursor]=useState<string|null>(null);const [hasMore,setHasMore]=useState(false);const [loadingMore,setLoadingMore]=useState(false);
 const adminRequest=useCallback(async(cursor?:string)=>{
  if(!user)throw new Error("Your administrator session has expired. Sign in again.");
  const token=await user.getIdToken();
  const query=new URLSearchParams({service:serviceKind});
  if(cursor)query.set("cursor",cursor);
  const base=process.env.NEXT_PUBLIC_API_URL||"http://localhost:5000";
  const response=await fetch(base+"/api/admin/service-products?"+query.toString(),{headers:{Authorization:"Bearer "+token},cache:"no-store"});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||"Service products could not be loaded.");
  return result;
 },[user,serviceKind]);
 const adminMutate=useCallback(async(path:string,method:"POST"|"PUT"|"DELETE",payload?:unknown)=>{
  if(!user)throw new Error("Your administrator session has expired. Sign in again.");
  const token=await user.getIdToken();const base=process.env.NEXT_PUBLIC_API_URL||"http://localhost:5000";
  const response=await fetch(base+"/api/admin/service-products"+path,{method,headers:{Authorization:"Bearer "+token,...(payload?{"Content-Type":"application/json"}:{})},...(payload?{body:JSON.stringify(payload)}:{}),cache:"no-store"});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||"Service product change could not be saved.");
  return result;
 },[user]);
 const load=useCallback(async()=>{
  const page=await adminRequest();
  setItems(Array.isArray(page.products)?page.products as Item[]:[]);
  setNextCursor(typeof page.nextCursor==="string"?page.nextCursor:null);
  setHasMore(page.hasMore===true);
 },[adminRequest]);
 const loadMore=useCallback(async()=>{
  if(!nextCursor||loadingMore)return;
  setLoadingMore(true);
  try{
   const page=await adminRequest(nextCursor);
   const incoming=Array.isArray(page.products)?page.products as Item[]:[];
   setItems(current=>{const known=new Set(current.map(item=>item.id));return [...current,...incoming.filter(item=>!known.has(item.id))]});
   setNextCursor(typeof page.nextCursor==="string"?page.nextCursor:null);
   setHasMore(page.hasMore===true);
   setNotice("");
  }catch(error){setNotice(error instanceof Error?error.message:"Could not load more products.")}
  finally{setLoadingMore(false)}
 },[adminRequest,nextCursor,loadingMore]);
 useEffect(()=>{let live=true;async function verify(){if(loading)return;if(!user){router.replace("/admin/login");return;}try{const p=await getDoc(doc(db,"users",user.uid));if(!p.exists()||p.data().role!=="admin"){await signOut(auth);router.replace("/admin/login");return;}if(live){setAuthorized(true);try{await load()}catch(e){console.error(e);setNotice(e instanceof Error ? e.message : "Could not read product records through the admin catalogue API.")}}}catch(e){console.error(e);if(live)setNotice("Could not verify admin access.")}finally{if(live)setChecking(false)}}verify();return()=>{live=false}},[user,loading,router,load]);
 function reset(){setForm({...blank,service:serviceKind});setEditing(null)}
 async function save(e:FormEvent){
  e.preventDefault();setSaving(true);
  try{
    const payload={...form,service:serviceKind,name:form.name.trim(),description:form.description.trim(),imageUrl:form.imageUrl.trim(),category:form.category.trim(),currency:form.currency.trim().toUpperCase(),metadata:form.metadata.trim()};
    if(editing)await adminMutate("/"+encodeURIComponent(editing),"PUT",payload);
    else await adminMutate("","POST",payload);
    reset();await load();setNotice("Product saved. Non-secret product notes are stored separately from the public catalogue.");
  }catch(e){console.error(e);setNotice(e instanceof Error?e.message:"Could not save product.")}finally{setSaving(false)}
}
 async function remove(item:Item){if(!window.confirm("Delete "+item.name+"?"))return;try{await adminMutate("/"+encodeURIComponent(item.id),"DELETE");await load();setNotice("Product deleted.")}catch(e){console.error(e);setNotice(e instanceof Error?e.message:"Could not delete product.")}}
 function edit(item:Item){setEditing(item.id);setForm({service:serviceKind,name:item.name,description:item.description||"",imageUrl:item.imageUrl||"",category:item.category||"",price:Number(item.price||0),currency:item.currency||"NGN",metadata:item.metadata||"",sortOrder:Number(item.sortOrder||0),active:Boolean(item.active)});window.scrollTo({top:0,behavior:"smooth"})}
 if (loading || checking) return <AppLoading message="Verifying secure administrator access..." />;
 if(!authorized)return <main className="kp-portal-loading">{notice||"Unable to verify administrator access."}</main>;
 const shown=items.filter(i=>i.service===serviceKind);
 return <main className="kp-portal-subpage"><header className="kp-portal-sub-topbar"><Link href="/admin"><ArrowLeft size={18}/> Admin overview</Link><span><ShieldCheck size={17}/> KizzPay Admin</span></header><div className="kp-portal-sub-content">
 <div className="kp-portal-sub-heading"><div><span className="kp-portal-kicker">SERVICE CONFIGURATION</span><h1>{kinds.find(k=>k.value===serviceKind)?.label} management</h1><p>Manage products, options, prices and availability for the {kinds.find(k=>k.value===serviceKind)?.label} customer page.</p></div><Package size={26}/></div>
 {notice&&<p className="kp-portal-feedback" role="status">{notice}</p>}
 <section className="kp-portal-panel"><div className="kp-portal-panel-heading"><div><h2>{editing?"Edit product":"Add a product or option"}</h2><p>Only active records are shown to customers.</p></div>{editing&&<button className="kp-portal-icon-button" type="button" onClick={reset}><X size={18}/></button>}</div>
 <form className="kp-portal-promo-form" onSubmit={save}>
 
 <label>Name<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
 <label>Description<input value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label>
 <label>Category / Provider<input value={form.category} onChange={e=>setForm({...form,category:e.target.value})} placeholder="e.g. United States, DSTV, Ikeja Electric"/></label>
 <label>Artwork URL<input type="url" value={form.imageUrl} onChange={e=>setForm({...form,imageUrl:e.target.value})} placeholder="https://..."/></label>
 <label>Price<input type="number" min="0" value={form.price} onChange={e=>setForm({...form,price:Number(e.target.value)})}/></label>
 <label>Currency<input value={form.currency} onChange={e=>setForm({...form,currency:e.target.value.toUpperCase()})}/></label>
 <label>Display order<input type="number" value={form.sortOrder} onChange={e=>setForm({...form,sortOrder:Number(e.target.value)})}/></label>
 <label className="wide">Non-secret product notes<input maxLength={2000} value={form.metadata} onChange={e=>setForm({...form,metadata:e.target.value})} placeholder="Provider SKU, denomination, package details..."/></label><p className="wide">Do not enter API keys, passwords, access tokens, webhook secrets or private keys. Provider credentials belong in server-side secret management, not catalogue notes.</p>
 <label className="kp-promo-active-toggle"><input type="checkbox" checked={form.active} onChange={e=>setForm({...form,active:e.target.checked})}/> Available to customers</label>
 <div className="wide"><button className="kp-portal-primary" disabled={saving}><Save size={16}/>{saving?"Saving...":"Save product"}</button></div>
 </form></section>
 <section className="kp-portal-panel"><div className="kp-portal-panel-heading"><div><h2>{kinds.find(k=>k.value===serviceKind)?.label} catalogue</h2><p>Only records for this service are shown here.</p></div></div>
 {shown.length===0?<p className="kp-portal-empty">No records yet. Add the first option above.</p>:shown.map(item=><article className="kp-portal-promo-item" key={item.id}><div className="kp-portal-promo-preview">{item.imageUrl?<img src={item.imageUrl} alt=""/>:<Package size={22}/>}</div><div className="kp-portal-promo-copy"><b>{item.name}</b><p>{item.category||item.description||"No extra details"} · {item.active?"Available":"Hidden"}</p></div><button className="kp-portal-secondary" type="button" onClick={()=>edit(item)}>Edit</button><button className="kp-portal-icon-button danger" type="button" onClick={()=>remove(item)} aria-label={"Delete "+item.name}><Trash2 size={17}/></button></article>)}
 {hasMore&&<div className="wide" style={{display:"flex",justifyContent:"center",paddingTop:16}}><button className="kp-portal-secondary" type="button" onClick={loadMore} disabled={loadingMore}>{loadingMore?"Loading...":"Load more products"}</button></div>}</section></div></main>
}
