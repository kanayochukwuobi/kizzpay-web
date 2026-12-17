"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, updateDoc } from "firebase/firestore";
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
  const [notice,setNotice]=useState(""); const [saving,setSaving]=useState(false);

  const load=useCallback(async()=>{
    const [gs,ps]=await Promise.all([getDocs(collection(db,"games")),getDocs(collection(db,"gamePacks"))]);
    setGames(gs.docs.map(d=>({id:d.id,...d.data()} as Game)).sort((a,b)=>a.sortOrder-b.sortOrder));
    setPacks(ps.docs.map(d=>({id:d.id,...d.data()} as Pack)).sort((a,b)=>a.sortOrder-b.sortOrder));
  },[]);
  useEffect(()=>{let live=true;async function verify(){if(loading)return;if(!user){router.replace("/admin/login");return;}try{const profile=await getDoc(doc(db,"users",user.uid));if(!profile.exists()||profile.data().role!=="admin"){await signOut(auth);router.replace("/admin/login");return;}if(live){setAuthorized(true);await load();}}catch(e){console.error(e);if(live)setNotice("Could not load game management data. Check Firestore permissions.");}finally{if(live)setChecking(false);}}verify();return()=>{live=false;};},[user,loading,router,load]);

  async function saveGame(e:FormEvent){e.preventDefault();setSaving(true);try{const payload={...gameForm,name:gameForm.name.trim(),updatedAt:serverTimestamp()};if(gameEdit)await updateDoc(doc(db,"games",gameEdit),payload);else await addDoc(collection(db,"games"),{...payload,createdAt:serverTimestamp()});setGameForm(emptyGame);setGameEdit(null);await load();setNotice("Game saved. The customer Games page will use this catalogue.");}catch(e){console.error(e);setNotice("Could not save game. Check administrator write permissions.");}finally{setSaving(false);}}
  async function savePack(e:FormEvent){e.preventDefault();setSaving(true);try{const payload={...packForm,name:packForm.name.trim(),updatedAt:serverTimestamp()};if(packEdit)await updateDoc(doc(db,"gamePacks",packEdit),payload);else await addDoc(collection(db,"gamePacks"),{...payload,createdAt:serverTimestamp()});setPackForm({...emptyPack,gameId:packForm.gameId});setPackEdit(null);await load();setNotice("Game pack saved and linked to its game.");}catch(e){console.error(e);setNotice("Could not save pack. Check administrator write permissions.");}finally{setSaving(false);}}
  async function remove(collectionName:"games"|"gamePacks",id:string){if(!window.confirm("Delete this record?"))return;try{await deleteDoc(doc(db,collectionName,id));await load();setNotice("Record deleted.");}catch(e){console.error(e);setNotice("Could not delete record.");}}
  if(loading||checking)return <main className="kp-portal-loading">Verifying secure admin access...</main>;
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
      {games.map(g=><article className="kp-portal-promo-row" key={g.id}>{g.imageUrl?<img src={g.imageUrl} alt=""/>:<span className="kp-portal-promo-placeholder"><Gamepad2/></span>}<div className="kp-portal-promo-copy"><b>{g.name}</b><span>{g.active?"Available":"Hidden"} · {packs.filter(p=>p.gameId===g.id).length} packs</span></div><button className="kp-portal-edit" onClick={()=>{setGameEdit(g.id);setGameForm({name:g.name,description:g.description||"",imageUrl:g.imageUrl||"",playerIdLabel:g.playerIdLabel||"Player ID",playerIdHint:g.playerIdHint||"",instructions:g.instructions||"",active:g.active,sortOrder:g.sortOrder||0});}}>Edit</button><button className="kp-portal-edit" onClick={()=>remove("games",g.id)} aria-label="Delete game"><Trash2 size={16}/></button></article>)}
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
    </section>
  </div></main>;
}
