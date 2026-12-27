"use client";


import AppLoading from "@/components/AppLoading";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Search, Gift, Globe2, Tv, Zap, ReceiptText, LockKeyhole, Sparkles, ChevronDown, Check } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { useKizzPayTheme } from "@/lib/useKizzPayTheme";
import "./service-product-page.css";

type Product = { id:string; name:string; description:string; imageUrl:string; category:string; price:number; currency:string; metadata:string };
type Promotion = { id:string; label:string; title:string; description:string; action:string; imageUrl:string; linkUrl:string };
type Kind = "gift_cards"|"foreign_numbers"|"cable_tv"|"electricity";
const config:Record<Kind,{title:string;subtitle:string;hero:string;intro:string;section:string;placeholder:string;icon:typeof Gift;field:string;fieldPlaceholder:string;button:string}> = {
 gift_cards:{title:"Gift Cards",subtitle:"Buy and sell gift cards",hero:"Gift Card Marketplace",intro:"Choose a gift card and enter its value.",section:"Select Gift Card",placeholder:"Search gift cards",icon:Gift,field:"Amount in USD",fieldPlaceholder:"Enter card value",button:"Continue"},
 foreign_numbers:{title:"Foreign Numbers",subtitle:"Get numbers for supported services",hero:"International Numbers",intro:"Choose a country and supported number service.",section:"Choose Number Option",placeholder:"Search countries or services",icon:Globe2,field:"Account email",fieldPlaceholder:"Enter your email address",button:"Continue"},
 cable_tv:{title:"TV Subscription",subtitle:"DSTV, GOtv and StarTimes",hero:"Cable Subscription",intro:"Select your TV provider and subscription package.",section:"Select Package",placeholder:"Search providers and packages",icon:Tv,field:"Smartcard / IUC Number",fieldPlaceholder:"Enter smartcard number",button:"Verify Details"},
 electricity:{title:"Electricity Bill",subtitle:"Prepaid and postpaid meter",hero:"Electricity Payment",intro:"Choose your electricity distribution company and meter type.",section:"Select Distribution Company",placeholder:"Search electricity providers",icon:Zap,field:"Meter Number",fieldPlaceholder:"Enter meter number",button:"Verify Meter"}
};
const api=process.env.NEXT_PUBLIC_API_URL||"http://localhost:5000";
export default function ServiceProductPage({kind}:{kind:Kind}){
 const {user,loading}=useAuth();const router=useRouter();const c=config[kind];const Icon=c.icon;
 const {theme}=useKizzPayTheme();const [products,setProducts]=useState<Product[]>([]);const [promos,setPromos]=useState<Promotion[]>([]);const [nextCursor,setNextCursor]=useState<string|null>(null);const [hasMore,setHasMore]=useState(false);const [loadingMore,setLoadingMore]=useState(false);
 const [selected,setSelected]=useState("");const [search,setSearch]=useState("");const [field,setField]=useState("");const [amount,setAmount]=useState("");const [promoIndex,setPromoIndex]=useState(0);const [busy,setBusy]=useState(true);const [meterType,setMeterType]=useState("Prepaid");const [numberType,setNumberType]=useState("One-Time Number");const [openChoice,setOpenChoice]=useState<"meter"|"number"|null>(null);const touch=useRef<number|null>(null);
 const current=products.find(p=>p.id===selected)||null;const promo=promos[promoIndex]||null;
 useEffect(()=>{let live=true;Promise.all([
 fetch(api+"/api/service-products/page?service="+kind,{cache:"no-store"}).then(r=>{if(!r.ok)throw Error("Catalogue could not be loaded");return r.json()}),
 fetch(api+"/api/promotions/page?placement="+kind,{cache:"no-store"}).then(r=>r.ok?r.json():{promotions:[]})
 ]).then(([p,b])=>{if(!live)return;setProducts(Array.isArray(p.products)?p.products:[]);setNextCursor(typeof p.nextCursor==="string"?p.nextCursor:null);setHasMore(p.hasMore===true);setPromos(Array.isArray(b.promotions)?b.promotions:[])}).catch(e=>console.error(c.title+" page data could not be loaded:",e)).finally(()=>{if(live)setBusy(false)});return()=>{live=false}},[kind,c.title]);
 useEffect(()=>{if(!user&&!loading)router.replace("/login")},[user,loading,router]);
 useEffect(()=>{if(promos.length<2)return;const t=window.setInterval(()=>setPromoIndex(i=>(i+1)%promos.length),5000);return()=>window.clearInterval(t)},[promos.length]);
 const filtered=useMemo(()=>products.filter(p=>(p.name+" "+p.description+" "+p.category).toLowerCase().includes(search.toLowerCase())),[products,search]);
 const loadMore=async()=>{if(!nextCursor||loadingMore)return;setLoadingMore(true);try{const response=await fetch(api+"/api/service-products/page?service="+kind+"&cursor="+encodeURIComponent(nextCursor),{cache:"no-store"});const result=await response.json().catch(()=>({}));if(!response.ok)throw Error(result.error||"More products could not be loaded.");const incoming=Array.isArray(result.products)?result.products as Product[]:[];setProducts(current=>{const known=new Set(current.map(item=>item.id));return [...current,...incoming.filter(item=>!known.has(item.id))]});setNextCursor(typeof result.nextCursor==="string"?result.nextCursor:null);setHasMore(result.hasMore===true)}catch(error){console.error(error)}finally{setLoadingMore(false)}};
 if (loading || !user) return <AppLoading message={`Loading ${c.title}...`} />;
 return <main className="kp-sp-page" data-theme={theme}>
 <header className="kp-sp-header"><Link href="/dashboard" aria-label="Back to dashboard"><ArrowLeft size={19}/></Link><div><h1>{c.title}</h1></div><Link className="kp-sp-history" href={`/dashboard/services/history?service=${kind}`}>History</Link></header>
 <div className="kp-sp-content">
 <section className="kp-sp-hero" onTouchStart={e=>touch.current=e.touches[0]?.clientX??null} onTouchEnd={e=>{if(touch.current===null||promos.length<2)return;const d=(e.changedTouches[0]?.clientX??touch.current)-touch.current;touch.current=null;if(Math.abs(d)>45)setPromoIndex(i=>(i+(d<0?1:-1)+promos.length)%promos.length)}} style={promo?.imageUrl?{backgroundImage:`linear-gradient(90deg,rgba(5,20,70,.94),rgba(5,35,110,.52)),url("${promo.imageUrl}")`}:undefined}>
 <span className="kp-sp-eyebrow"><Sparkles size={13}/>{promo?.label||c.title.toUpperCase()}</span><h2>{promo?.title||c.hero}</h2><p>{promo?.description||c.intro}</p>{promo?.linkUrl&&<a href={promo.linkUrl}>{promo.action||"Explore offer"}</a>}
 {promos.length>1&&<div className="kp-sp-dots">{promos.map((p,i)=><button key={p.id} className={i===promoIndex?"active":""} onClick={()=>setPromoIndex(i)} aria-label={"Promotion "+(i+1)}/>)}</div>}
 </section>
 <section className="kp-sp-panel"><div className="kp-sp-title"><span><Icon size={23}/></span><div><h2>{c.section}</h2><p>{c.intro}</p></div></div>
 <label className="kp-sp-search"><Search size={20}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder={c.placeholder}/></label>
 {busy?<p className="kp-sp-empty">Loading available options...</p>:filtered.length?<div className="kp-sp-grid">{filtered.map(p=><button key={p.id} type="button" className={selected===p.id?"selected":""} onClick={()=>setSelected(p.id)}>{p.imageUrl?<img src={p.imageUrl} alt=""/>:<span className="kp-sp-product-icon"><Icon size={30}/></span>}<b>{p.name}</b>{p.description&&<small>{p.description}</small>}{p.price>0&&<strong>{new Intl.NumberFormat("en-NG",{style:"currency",currency:p.currency||"NGN",maximumFractionDigits:0}).format(p.price)}</strong>}</button>)}</div>:<p className="kp-sp-empty">No options are currently available. Please check back soon.</p>}{!busy&&hasMore&&<button type="button" onClick={loadMore} disabled={loadingMore} style={{display:"block",margin:"18px auto 0",padding:"11px 20px",borderRadius:12,border:"1px solid #b8c9ed",background:"transparent",color:"inherit",fontWeight:700,cursor:"pointer"}}>{loadingMore?"Loading...":"Load more options"}</button>}
 </section>
 <section className="kp-sp-panel"><div className="kp-sp-title"><span><ReceiptText size={23}/></span><div><h2>{kind==="gift_cards"?"Card Details":kind==="foreign_numbers"?"Delivery Details":kind==="cable_tv"?"Smartcard Verification":"Meter Verification"}</h2><p>{current?current.name:"Select an option first"}</p></div></div>
 {kind==="gift_cards"&&<label className="kp-sp-field"><span>{c.field}</span><input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value.replace(/[^0-9.]/g,""))} placeholder={c.fieldPlaceholder}/></label>}
 {kind!=="gift_cards"&&<label className="kp-sp-field"><span>{c.field}</span><input value={field} onChange={e=>setField(e.target.value)} disabled={!current} placeholder={c.fieldPlaceholder}/></label>}
 {kind==="electricity"&&<label className="kp-sp-field"><span>Meter Type</span><div className="kp-sp-select"><button type="button" className={openChoice==="meter"?"kp-sp-select-trigger open":"kp-sp-select-trigger"} aria-haspopup="listbox" aria-expanded={openChoice==="meter"} onClick={()=>setOpenChoice(v=>v==="meter"?null:"meter")}><span>{meterType}</span><ChevronDown size={17}/></button>{openChoice==="meter"&&<><button type="button" className="kp-sp-select-dismiss" aria-label="Close meter type options" onClick={()=>setOpenChoice(null)}/><div className="kp-sp-select-menu" role="listbox" aria-label="Meter type">{["Prepaid","Postpaid"].map(option=><button type="button" role="option" aria-selected={meterType===option} className={meterType===option?"selected":""} key={option} onClick={()=>{setMeterType(option);setOpenChoice(null)}}><span>{option}</span>{meterType===option&&<Check size={16}/>}</button>)}</div></>}</div></label>}
 {kind==="foreign_numbers"&&<label className="kp-sp-field"><span>Number Type</span><div className="kp-sp-select"><button type="button" className={openChoice==="number"?"kp-sp-select-trigger open":"kp-sp-select-trigger"} aria-haspopup="listbox" aria-expanded={openChoice==="number"} onClick={()=>setOpenChoice(v=>v==="number"?null:"number")}><span>{numberType}</span><ChevronDown size={17}/></button>{openChoice==="number"&&<><button type="button" className="kp-sp-select-dismiss" aria-label="Close number type options" onClick={()=>setOpenChoice(null)}/><div className="kp-sp-select-menu" role="listbox" aria-label="Number type">{["One-Time Number","Rentals"].map(option=><button type="button" role="option" aria-selected={numberType===option} className={numberType===option?"selected":""} key={option} onClick={()=>{setNumberType(option);setOpenChoice(null)}}><span>{option}</span>{numberType===option&&<Check size={16}/>}</button>)}</div></>}</div></label>}
 <div className="kp-sp-summary"><div><span>Selection</span><b>{current?.name||"--"}</b></div><div><span>Price</span><b>{current&&current.price>0?new Intl.NumberFormat("en-NG",{style:"currency",currency:current.currency||"NGN",maximumFractionDigits:0}).format(current.price):"Shown after verification"}</b></div></div>
 <button className="kp-sp-submit" disabled={!current||(kind==="gift_cards"?!amount||Number(amount)<=0:!field.trim())}><LockKeyhole size={19}/>{c.button}</button><p className="kp-sp-note">Transactions will be enabled after the relevant provider integration and verification are completed.</p>
 </section></div></main>
}
