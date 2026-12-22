"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Gamepad2, Search, UserRound, Gem, ReceiptText, LockKeyhole, Sparkles } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import "./games.css";

type Game = { id: string; name: string; description: string; imageUrl: string; playerIdLabel: string; playerIdHint: string; instructions: string };
type Pack = { id: string; gameId: string; name: string; description: string; price: number; currency: string };
type Promotion = { id: string; label: string; title: string; description: string; action: string; imageUrl: string; linkUrl: string };

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-NG", { style: "currency", currency: currency === "NGN" ? "NGN" : currency, maximumFractionDigits: 0 }).format(amount);

export default function GamesPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  const [games, setGames] = useState<Game[]>([]);
  const [gamesCursor, setGamesCursor] = useState<string | null>(null);
  const [hasMoreGames, setHasMoreGames] = useState(false);
  const [loadingMoreGames, setLoadingMoreGames] = useState(false);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [packsCursor, setPacksCursor] = useState<string | null>(null);
  const [hasMorePacks, setHasMorePacks] = useState(false);
  const [loadingMorePacks, setLoadingMorePacks] = useState(false);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [gameId, setGameId] = useState("");
  const [packId, setPackId] = useState("");
  const [playerId, setPlayerId] = useState("");
  const [search, setSearch] = useState("");
  const [loadingGames, setLoadingGames] = useState(true);
  const [loadingPacks, setLoadingPacks] = useState(false);
  const [promoIndex, setPromoIndex] = useState(0);
  const touchStart = useRef<number | null>(null);
  const activeGameId = useRef(gameId);
  activeGameId.current = gameId;
  const selectedGame = games.find((game) => game.id === gameId) || null;
  const selectedPack = packs.find((pack) => pack.id === packId) || null;
  const filteredGames = useMemo(() => games.filter((game) => game.name.toLowerCase().includes(search.toLowerCase())), [games, search]);
  const promo = promotions[promoIndex] || null;

  useEffect(() => {
    const sync = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "light" ? "light" : "dark");
    sync(); window.addEventListener("storage", sync); window.addEventListener("kizzpay-theme-change", sync);
    return () => { window.removeEventListener("storage", sync); window.removeEventListener("kizzpay-theme-change", sync); };
  }, []);

  useEffect(() => {
    let live = true;
    Promise.all([
      fetch(`${apiBase}/api/games/page`, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error("Games could not be loaded"); return r.json(); }),
      fetch(`${apiBase}/api/promotions/page?placement=games`, { cache: "no-store" }).then((r) => r.ok ? r.json() : { promotions: [] }),
    ]).then(([gameData, promoData]) => {
      if (!live) return;
      setGames(Array.isArray(gameData.games) ? gameData.games : []);
      setGamesCursor(typeof gameData.nextCursor === "string" ? gameData.nextCursor : null);
      setHasMoreGames(gameData.hasMore === true);
      setPromotions(Array.isArray(promoData.promotions) ? promoData.promotions : []);
    }).catch((error) => console.error("Games page data could not be loaded:", error)).finally(() => { if (live) setLoadingGames(false); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!user && !loading) router.replace("/login");
  }, [user, loading, router]);

  useEffect(() => {
    if (!gameId) { setPacks([]); setPackId(""); setPacksCursor(null); setHasMorePacks(false); return; }
    let live = true; setLoadingPacks(true); setPackId(""); setPacks([]); setPacksCursor(null); setHasMorePacks(false);
    fetch(`${apiBase}/api/game-packs/page?gameId=${encodeURIComponent(gameId)}`, { cache: "no-store" })
      .then((r) => { if (!r.ok) throw new Error("Game packs could not be loaded"); return r.json(); })
      .then((data) => { if (live) { setPacks(Array.isArray(data.packs) ? data.packs : []); setPacksCursor(typeof data.nextCursor === "string" ? data.nextCursor : null); setHasMorePacks(data.hasMore === true); } })
      .catch((error) => { console.error(error); if (live) setPacks([]); })
      .finally(() => { if (live) setLoadingPacks(false); });
    return () => { live = false; };
  }, [gameId]);

  async function loadMoreGames() {
    if (!gamesCursor || loadingMoreGames) return;
    setLoadingMoreGames(true);
    try {
      const response = await fetch(`${apiBase}/api/games/page?cursor=${encodeURIComponent(gamesCursor)}`, { cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "More games could not be loaded.");
      const incoming = Array.isArray(result.games) ? result.games as Game[] : [];
      setGames((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !known.has(item.id))];
      });
      setGamesCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMoreGames(result.hasMore === true);
    } catch (error) {
      console.error(error);
    } finally {
      setLoadingMoreGames(false);
    }
  }

  async function loadMorePacks() {
    if (!gameId || !packsCursor || loadingMorePacks) return;
    const requestedGameId = gameId;
    setLoadingMorePacks(true);
    try {
      const response = await fetch(`${apiBase}/api/game-packs/page?gameId=${encodeURIComponent(requestedGameId)}&cursor=${encodeURIComponent(packsCursor)}`, { cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "More game packs could not be loaded.");
      if (activeGameId.current !== requestedGameId) return;
      const incoming = Array.isArray(result.packs) ? result.packs as Pack[] : [];
      setPacks((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => !known.has(item.id))];
      });
      setPacksCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMorePacks(result.hasMore === true);
    } catch (error) {
      console.error(error);
    } finally {
      setLoadingMorePacks(false);
    }
  }

  useEffect(() => {
    if (promotions.length < 2) return;
    const timer = window.setInterval(() => setPromoIndex((current) => (current + 1) % promotions.length), 5000);
    return () => window.clearInterval(timer);
  }, [promotions.length]);

  if (loading || !user) return <main className="kp-games-loading" style={{ background: theme === "dark" ? "#080f20" : "#f3f6ff", color: theme === "dark" ? "#a4b0c7" : "#65718a", minHeight: "100vh", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 650 }}>Loading Games...</main>;

  return (
    <main className="kp-games-page" data-theme={theme}>
      <header className="kp-games-header">
        <Link href="/dashboard/services" aria-label="Back to services"><ArrowLeft size={22} /></Link>
        <div><h1>Games</h1></div>
        <Link className="kp-games-history" href="/dashboard/services/history?service=games">History</Link>
      </header>

      <div className="kp-games-content">
        <section className="kp-games-promo" aria-label="Games promotions" onTouchStart={(e) => { touchStart.current = e.touches[0]?.clientX ?? null; }} onTouchEnd={(e) => { if (touchStart.current === null || promotions.length < 2) return; const delta = (e.changedTouches[0]?.clientX ?? touchStart.current) - touchStart.current; touchStart.current = null; if (Math.abs(delta) > 45) setPromoIndex((i) => (i + (delta < 0 ? 1 : -1) + promotions.length) % promotions.length); }} style={promo?.imageUrl ? { backgroundImage: `linear-gradient(90deg,rgba(5,20,70,.96),rgba(5,35,110,.58)),url("${promo.imageUrl}")` } : undefined}>
          {promo ? <><span className="kp-games-eyebrow"><Sparkles size={13} />{promo.label}</span><h2>{promo.title}</h2><p>{promo.description}</p>{promo.linkUrl && <a href={promo.linkUrl}>{promo.action || "Explore offer"}</a>}</> : <><span className="kp-games-eyebrow">GAME TOP-UP</span><h2>Game Top-Up Store</h2><p>Choose a game and browse available top-up packs.</p></>}
          {promotions.length > 1 && <div className="kp-games-dots">{promotions.map((item, i) => <button key={item.id} type="button" className={i === promoIndex ? "active" : ""} onClick={() => setPromoIndex(i)} aria-label={`Show promotion ${i + 1}`} />)}</div>}
        </section>

        <section className="kp-games-panel">
          <div className="kp-games-section-title"><span><Gamepad2 size={23} /></span><div><h2>Select Game</h2><p>Search and choose a game</p></div></div>
          <label className="kp-games-search"><Search size={21} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search game" /></label>
          {loadingGames ? <p className="kp-games-empty">Loading available games...</p> : filteredGames.length ? <div className="kp-games-grid">{filteredGames.map((game) => <button type="button" key={game.id} className={gameId === game.id ? "selected" : ""} onClick={() => { setGameId(game.id); setPlayerId(""); }}><span className="kp-games-art">{game.imageUrl ? <img src={game.imageUrl} alt="" /> : <Gamepad2 size={34} />}</span><b>{game.name}</b></button>)}</div> : <p className="kp-games-empty">No games are available right now.</p>}{!loadingGames && hasMoreGames && <button type="button" onClick={loadMoreGames} disabled={loadingMoreGames} style={{display:"block",margin:"16px auto 0",padding:"10px 18px",borderRadius:12,border:"1px solid #8da9dc",background:"transparent",color:"inherit",fontWeight:700}}>{loadingMoreGames?"Loading...":"Load more games"}</button>}
        </section>

        <section className="kp-games-panel">
          <div className="kp-games-section-title"><span><UserRound size={23} /></span><div><h2>Player Details</h2><p>{selectedGame ? selectedGame.instructions || "Enter the player account details" : "Select a game first"}</p></div></div>
          <label className="kp-games-input"><UserRound size={21} /><input value={playerId} onChange={(e) => setPlayerId(e.target.value)} disabled={!selectedGame} placeholder={selectedGame?.playerIdLabel || "Player ID"} /></label>
          {selectedGame?.playerIdHint && <p className="kp-games-hint">{selectedGame.playerIdHint}</p>}
        </section>

        <section className="kp-games-panel">
          <div className="kp-games-section-title"><span><Gem size={23} /></span><div><h2>Select Pack</h2><p>{selectedGame ? `Available packs for ${selectedGame.name}` : "Packs appear here"}</p></div></div>
          {!selectedGame ? <p className="kp-games-empty">Select a game to see its packs</p> : loadingPacks ? <p className="kp-games-empty">Loading packs...</p> : packs.length ? <div className="kp-games-pack-grid">{packs.map((pack) => <button type="button" key={pack.id} className={packId === pack.id ? "selected" : ""} onClick={() => setPackId(pack.id)}><b>{pack.name}</b>{pack.description && <small>{pack.description}</small>}<strong>{money(pack.price, pack.currency)}</strong></button>)}</div> : <p className="kp-games-empty">No packs are currently available for this game.</p>}{hasMorePacks && <button type="button" onClick={loadMorePacks} disabled={loadingMorePacks} style={{display:"block",margin:"16px auto 0",padding:"10px 18px",borderRadius:12,border:"1px solid #8da9dc",background:"transparent",color:"inherit",fontWeight:700}}>{loadingMorePacks?"Loading...":"Load more packs"}</button>}
        </section>

        <section className="kp-games-panel kp-games-summary">
          <div className="kp-games-section-title"><span><ReceiptText size={23} /></span><div><h2>Order Summary</h2><p>Check your selection before continuing</p></div></div>
          <div className="kp-games-summary-box"><div><span>Game</span><b>{selectedGame?.name || "--"}</b></div><div><span>Player ID</span><b>{playerId || "--"}</b></div><div><span>Pack</span><b>{selectedPack?.name || "--"}</b></div><div><span>Total to pay</span><b>{selectedPack ? money(selectedPack.price, selectedPack.currency) : "--"}</b></div></div>
          <button type="button" className="kp-games-submit" disabled={!selectedGame || !playerId.trim() || !selectedPack}><LockKeyhole size={20} /> Continue</button>
          <p className="kp-games-hint">Purchases will be enabled when the game provider transaction connection is configured.</p>
        </section>
      </div>
    </main>
  );
}
