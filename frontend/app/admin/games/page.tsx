"use client";


import AppLoading from "@/components/AppLoading";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { signOut } from "firebase/auth";
import { ArrowLeft, Gamepad2, Plus, Save, ShieldCheck, Trash2, X } from "lucide-react";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

type Game = { id: string; name: string; description: string; imageUrl: string; playerIdLabel: string; playerIdHint: string; instructions: string; active: boolean; sortOrder: number };
type Pack = { id: string; gameId: string; name: string; description: string; price: number; currency: string; active: boolean; sortOrder: number };
const emptyGame = { name: "", description: "", imageUrl: "", playerIdLabel: "Player ID", playerIdHint: "", instructions: "", active: true, sortOrder: 0 };
const emptyPack = { gameId: "", name: "", description: "", price: 0, currency: "NGN", active: true, sortOrder: 0 };

export default function AdminGamesPage() {
  const { user, loading } = useAuth(); const router = useRouter();
  const [checking,setChecking]=useState(true); const [authorized,setAuthorized]=useState(false);
  const [games,setGames]=useState<Game[]>([]); const [packs,setPacks]=useState<Pack[]>([]);
  const [gameForm,setGameForm]=useState(emptyGame); const [packForm,setPackForm]=useState(emptyPack);
  const [gameEdit,setGameEdit]=useState<string|null>(null); const [packEdit,setPackEdit]=useState<string|null>(null);
  const [notice,setNotice]=useState(""); const [saving,setSaving]=useState(false); const [gamesCursor,setGamesCursor]=useState<string|null>(null); const [packsCursor,setPacksCursor]=useState<string|null>(null); const [hasMoreGames,setHasMoreGames]=useState(false); const [hasMorePacks,setHasMorePacks]=useState(false); const [loadingMoreGames,setLoadingMoreGames]=useState(false); const [loadingMorePacks,setLoadingMorePacks]=useState(false);

  const adminRequest=useCallback(async(path:string,cursor?:string)=>{
    if(!user)throw new Error("Your administrator session has expired. Sign in again.");
    const token=await user.getIdToken();const query=cursor?"?cursor="+encodeURIComponent(cursor):"";
    const base=process.env.NEXT_PUBLIC_API_URL||"http://localhost:5000";
    const response=await fetch(base+path+query,{headers:{Authorization:"Bearer "+token},cache:"no-store"});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||"Game catalogue could not be loaded.");
    return result;
  },[user]);
  const adminMutate=useCallback(async(path:string,method:"POST"|"PUT"|"DELETE",payload?:unknown)=>{
    if(!user)throw new Error("Your administrator session has expired. Sign in again.");
    const token=await user.getIdToken();const base=process.env.NEXT_PUBLIC_API_URL||"http://localhost:5000";
    const response=await fetch(base+"/api/admin"+path,{method,headers:{Authorization:"Bearer "+token,...(payload?{"Content-Type":"application/json"}:{})},...(payload?{body:JSON.stringify(payload)}:{}),cache:"no-store"});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||"The catalogue change could not be saved.");
    return result;
  },[user]);
  const load=useCallback(async()=>{
    const [gamePage,packPage]=await Promise.all([
      adminRequest("/api/admin/games/page"),
      adminRequest("/api/admin/game-packs/page"),
    ]);
    setGames(Array.isArray(gamePage.games)?gamePage.games as Game[]:[]);
    setPacks(Array.isArray(packPage.packs)?packPage.packs as Pack[]:[]);
    setGamesCursor(typeof gamePage.nextCursor==="string"?gamePage.nextCursor:null);
    setPacksCursor(typeof packPage.nextCursor==="string"?packPage.nextCursor:null);
    setHasMoreGames(gamePage.hasMore===true);setHasMorePacks(packPage.hasMore===true);
  },[adminRequest]);
  const loadMoreGames=useCallback(async()=>{
    if(!gamesCursor||loadingMoreGames)return;setLoadingMoreGames(true);
    try{const page=await adminRequest("/api/admin/games/page",gamesCursor);const incoming=Array.isArray(page.games)?page.games as Game[]:[];
      setGames(current=>{const known=new Set(current.map(x=>x.id));return [...current,...incoming.filter(x=>!known.has(x.id))]});
      setGamesCursor(typeof page.nextCursor==="string"?page.nextCursor:null);setHasMoreGames(page.hasMore===true);
    }catch(error){setNotice(error instanceof Error?error.message:"Could not load more games.");}finally{setLoadingMoreGames(false);}
  },[adminRequest,gamesCursor,loadingMoreGames]);
  const loadMorePacks=useCallback(async()=>{
    if(!packsCursor||loadingMorePacks)return;setLoadingMorePacks(true);
    try{const page=await adminRequest("/api/admin/game-packs/page",packsCursor);const incoming=Array.isArray(page.packs)?page.packs as Pack[]:[];
      setPacks(current=>{const known=new Set(current.map(x=>x.id));return [...current,...incoming.filter(x=>!known.has(x.id))]});
      setPacksCursor(typeof page.nextCursor==="string"?page.nextCursor:null);setHasMorePacks(page.hasMore===true);
    }catch(error){setNotice(error instanceof Error?error.message:"Could not load more packs.");}finally{setLoadingMorePacks(false);}
  },[adminRequest,packsCursor,loadingMorePacks]);
  useEffect(()=>{let live=true;async function verify(){if(loading)return;if(!user){router.replace("/admin/login");return;}try{const profile=await getDoc(doc(db,"users",user.uid));if(!profile.exists()||profile.data().role!=="admin"){await signOut(auth);router.replace("/admin/login");return;}if(live){setAuthorized(true);await load();}}catch(e){console.error(e);if(live)setNotice("Could not load game management data. Check Firestore permissions.");}finally{if(live)setChecking(false);}}verify();return()=>{live=false;};},[user,loading,router,load]);

  async function saveGame(e:FormEvent){e.preventDefault();setSaving(true);try{const payload={...gameForm,name:gameForm.name.trim()};if(gameEdit)await adminMutate("/games/"+encodeURIComponent(gameEdit),"PUT",payload);else await adminMutate("/games","POST",payload);setGameForm(emptyGame);setGameEdit(null);await load();setNotice("Game saved. The customer Games page will use this catalogue.");}catch(e){console.error(e);setNotice(e instanceof Error?e.message:"Could not save game.");}finally{setSaving(false);}}
  async function savePack(e:FormEvent){e.preventDefault();setSaving(true);try{const payload={...packForm,name:packForm.name.trim()};if(packEdit)await adminMutate("/game-packs/"+encodeURIComponent(packEdit),"PUT",payload);else await adminMutate("/game-packs","POST",payload);setPackForm({...emptyPack,gameId:packForm.gameId});setPackEdit(null);await load();setNotice("Game pack saved and linked to its game.");}catch(e){console.error(e);setNotice(e instanceof Error?e.message:"Could not save pack.");}finally{setSaving(false);}}
  async function remove(collectionName:"games"|"gamePacks",id:string){if(!window.confirm("Delete this record?"))return;try{await adminMutate("/"+(collectionName==="games"?"games":"game-packs")+"/"+encodeURIComponent(id),"DELETE");await load();setNotice("Record deleted.");}catch(e){console.error(e);setNotice(e instanceof Error?e.message:"Could not delete record.");}}
  if (loading || checking) return <AppLoading message="Verifying secure administrator access..." />;
  if(!authorized)return <main className="kp-portal-loading">{notice||"Unable to verify administrator access."}</main>;

  return <main className="kp-portal-subpage"><header className="kp-portal-sub-topbar"><Link href="/admin"><ArrowLeft size={18}/> Admin overview</Link><span><ShieldCheck size={17}/> KizzPay Admin</span></header><div className="kp-portal-sub-content">
    <div className="kp-portal-sub-heading"><div><span className="kp-portal-kicker">DIGITAL PRODUCTS</span><h1>Games catalogue</h1><p>Manage the games, artwork, player ID instructions and top-up packs shown to customers.</p></div><Gamepad2 size={26}/></div>
    {notice&&<p className="kp-portal-feedback" role="status">{notice}</p>}
    <section className="kp-portal-panel"><div className="kp-portal-panel-heading"><div><h2>{gameEdit?"Edit game":"Add a game"}</h2><p>Game details and player account field configuration.</p></div>{gameEdit&&<button className="kp-portal-icon-button" onClick={()=>{setGameEdit(null);setGameForm(emptyGame);}}><X size={18}/></button>}</div>
      <form className="kp-portal-promo-form" onSubmit={saveGame}>
        <label>Game name<input required value={gameForm.name} onChange={e=>setGameForm({...gameForm,name:e.target.value})}/></label>
        <label>Display order<input type="number" value={gameForm.sortOrder} onChange={e=>setGameForm({...gameForm,sortOrder:Number(e.target.value)})}/></label>
        <label className="wide">Description<input value={gameForm.description} onChange={e=>setGameForm({...gameForm,description:e.target.value})}/></label>
        <label className="wide">Artwork image URL<input type="url" value={gameForm.imageUrl} onChange={e=>setGameForm({...gameForm,imageUrl:e.target.value})} placeholder="https://..."/></label>
        <label>Player ID label<input value={gameForm.playerIdLabel} onChange={e=>setGameForm({...gameForm,playerIdLabel:e.target.value})}/></label>
        <label>Player ID hint<input value={gameForm.playerIdHint} onChange={e=>setGameForm({...gameForm,playerIdHint:e.target.value})}/></label>
        <label className="wide">Instructions<input value={gameForm.instructions} onChange={e=>setGameForm({...gameForm,instructions:e.target.value})}/></label>
        <label className="kp-portal-checkbox"><input type="checkbox" checked={gameForm.active} onChange={e=>setGameForm({...gameForm,active:e.target.checked})}/> Available to customers</label>
        <div className="kp-portal-form-actions"><button disabled={saving}><Save size={16}/>{saving?"Saving...":gameEdit?"Save game":"Add game"}</button></div>
      </form>
      {games.map(g=><article className="kp-portal-promo-row" key={g.id}>{g.imageUrl?<img src={g.imageUrl} alt=""/>:<span className="kp-portal-promo-placeholder"><Gamepad2/></span>}<div className="kp-portal-promo-copy"><b>{g.name}</b><span>{g.active?"Available":"Hidden"}</span></div><button className="kp-portal-edit" onClick={()=>{setGameEdit(g.id);setGameForm({name:g.name,description:g.description||"",imageUrl:g.imageUrl||"",playerIdLabel:g.playerIdLabel||"Player ID",playerIdHint:g.playerIdHint||"",instructions:g.instructions||"",active:g.active,sortOrder:g.sortOrder||0});}}>Edit</button><button className="kp-portal-edit" onClick={()=>remove("games",g.id)} aria-label="Delete game"><Trash2 size={16}/></button></article>)}
      {hasMoreGames&&<div className="kp-portal-form-actions"><button type="button" onClick={loadMoreGames} disabled={loadingMoreGames}>{loadingMoreGames?"Loading...":"Load more games"}</button></div>}
    </section>
    <section className="kp-portal-panel"><div className="kp-portal-panel-heading"><div><h2>{packEdit?"Edit pack":"Add a top-up pack"}</h2><p>Each pack belongs to one game and is loaded from this catalogue.</p></div>{packEdit&&<button className="kp-portal-icon-button" onClick={()=>{setPackEdit(null);setPackForm(emptyPack);}}><X size={18}/></button>}</div>
      <form className="kp-portal-promo-form" onSubmit={savePack}>
        <label className="wide">Game<select required value={packForm.gameId} onChange={e=>setPackForm({...packForm,gameId:e.target.value})}><option value="">Choose a game</option>{games.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        <label>Pack name<input required value={packForm.name} onChange={e=>setPackForm({...packForm,name:e.target.value})}/></label>
        <label>Price<input required min="1" type="number" value={packForm.price||""} onChange={e=>setPackForm({...packForm,price:Number(e.target.value)})}/></label>
        <label>Currency<select value={packForm.currency} onChange={e=>setPackForm({...packForm,currency:e.target.value})}><option value="NGN">NGN</option><option value="USD">USD</option></select></label>
        <label>Display order<input type="number" value={packForm.sortOrder} onChange={e=>setPackForm({...packForm,sortOrder:Number(e.target.value)})}/></label>
        <label className="wide">Pack description<input value={packForm.description} onChange={e=>setPackForm({...packForm,description:e.target.value})}/></label>
        <label className="kp-portal-checkbox"><input type="checkbox" checked={packForm.active} onChange={e=>setPackForm({...packForm,active:e.target.checked})}/> Available to customers</label>
        <div className="kp-portal-form-actions"><button disabled={saving||!games.length}><Plus size={16}/>{saving?"Saving...":packEdit?"Save pack":"Add pack"}</button></div>
      </form>
      {packs.map(p=><article className="kp-portal-promo-row" key={p.id}><span className="kp-portal-promo-placeholder"><Gamepad2/></span><div className="kp-portal-promo-copy"><b>{p.name}</b><span>{games.find(g=>g.id===p.gameId)?.name||"Unlinked game"} · {p.currency} {p.price.toLocaleString("en-NG")} · {p.active?"Available":"Hidden"}</span></div><button className="kp-portal-edit" onClick={()=>{setPackEdit(p.id);setPackForm({gameId:p.gameId,name:p.name,description:p.description||"",price:p.price,currency:p.currency||"NGN",active:p.active,sortOrder:p.sortOrder||0});}}>Edit</button><button className="kp-portal-edit" onClick={()=>remove("gamePacks",p.id)} aria-label="Delete pack"><Trash2 size={16}/></button></article>)}
      {hasMorePacks&&<div className="kp-portal-form-actions"><button type="button" onClick={loadMorePacks} disabled={loadingMorePacks}>{loadingMorePacks?"Loading...":"Load more packs"}</button></div>}
    </section>
  </div></main>;
}
