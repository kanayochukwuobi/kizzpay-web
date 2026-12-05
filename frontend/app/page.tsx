"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight, ArrowUpRight, Check, ChevronDown, Menu, X, Phone, Wifi,
  Gift, Wallet, Zap, Globe2, ShieldCheck, Smartphone, Sparkles, Coins,
  CreditCard, Plane, Headphones, Facebook, Instagram, Youtube, Twitter,
  CircleHelp, Play, MoveUpRight, LockKeyhole, ShoppingBag, Send, ChevronLeft, ChevronRight
} from "lucide-react";

const services = [
  { icon: Phone, title: "Virtual numbers", text: "Access international numbers for supported verification and communication services.", tint: "lilac", tag: "STAY CONNECTED" },
  { icon: Wifi, title: "Global eSIMs", text: "Get connected on your travels with digital data plans for supported destinations.", tint: "mint", tag: "TRAVEL SMARTER" },
  { icon: Gift, title: "Gift cards", text: "Buy and sell popular gift cards through a simple, guided experience.", tint: "peach", tag: "BUY & SELL" },
  { icon: Sparkles, title: "Social services", text: "Explore digital tools to support your online presence and creativity.", tint: "blue", tag: "GROW ONLINE" },
  { icon: Zap, title: "Bill payments", text: "Take care of airtime, data and supported everyday utility payments.", tint: "yellow", tag: "EVERYDAY MADE EASY" },
  { icon: Coins, title: "Digital assets", text: "Explore supported digital-asset services with clear transaction information.", tint: "rose", tag: "DIGITAL VALUE" },
];

const faqs = [
  ["What is KizzPay?", "KizzPay is a digital services platform bringing connectivity, gift cards and everyday digital services together in one place."],
  ["What services can I use on KizzPay?", "KizzPay is being developed around virtual numbers, eSIMs, gift cards, social services, bill payments and supported digital-asset services. Availability may vary by location."],
  ["How do I get started?", "Use the Get started link to follow the account and onboarding process when registration is available."],
  ["Can I use KizzPay outside Nigeria?", "Some KizzPay services are intended for international use. Supported countries and service availability will be shown with each product."],
  ["How does KizzPay protect my account?", "Account security and responsible handling of customer information are important platform requirements. Specific security and privacy details will be published with the relevant services."],
];

function Logo() {
  return <a className="logo" href="#top" aria-label="KizzPay home"><Image src="/images/kizzpay-logo.png" alt="" width={43} height={43} priority/><span>Kizz<span>Pay</span><small>Pay Smart. Live Better.</small></span></a>;
}

function PhonePreview() {
  return <div className="device-wrap" aria-label="KizzPay app preview">
    <div className="device-glow"/><div className="device-orbit orbit-one"/><div className="device-orbit orbit-two"/>
    <div className="device">
      <div className="device-island"/><div className="device-top"><span>9:41</span><span>●●● ◖</span></div>
      <div className="device-welcome"><div><small>GOOD MORNING</small><b>Welcome to KizzPay</b></div><span className="avatar-k">K</span></div>
      <div className="balance-card"><small>YOUR KIZZPAY WALLET</small><strong>₦ 248,500<span>.00</span></strong><div><span>••••  ••••  ••••  4821</span><span>VISA</span></div></div>
      <div className="quick-label">Quick actions <span>See all</span></div>
      <div className="quick-grid"><div><i><Wallet/></i><b>Top up</b></div><div><i><Send/></i><b>Transfer</b></div><div><i><Gift/></i><b>Gift cards</b></div><div><i><Globe2/></i><b>Explore</b></div></div>
      <div className="device-activity"><b>Recent activity</b><div><i><Wifi/></i><span><b>Data bundle</b><small>Today, 10:42 AM</small></span><strong>− ₦2,500</strong></div><div><i><Gift/></i><span><b>Gift card sale</b><small>Yesterday</small></span><strong className="positive">+ ₦18,200</strong></div></div>
      <div className="device-nav"><span>⌂<small>Home</small></span><span>◈<small>Services</small></span><span>▣<small>Activity</small></span><span>◎<small>Profile</small></span></div>
    </div>
    <div className="float-note note-secure"><i><ShieldCheck/></i><span><b>Secure by design</b><small>Your peace of mind matters</small></span><Check/></div>
    <div className="float-note note-fast"><i><Zap/></i><span><b>Everything in one place</b><small>One smoother experience</small></span></div>
    <span className="orbit-star star-a">✦</span><span className="orbit-star star-b">✧</span>
  </div>;
}

function PromoSection({ id, eyebrow, title, accent, text, action, image, imageAlt, theme = "dark", reverse = false }: {
  id: string; eyebrow: string; title: string; accent: string; text: string; action: string; image: string; imageAlt: string; theme?: string; reverse?: boolean;
}) {
  return <section id={id} className={`photo-promo promo-slide ${theme} ${reverse ? "reverse" : ""}`}>
    <div className="promo-photo"><Image src={image} alt={imageAlt} fill sizes="100vw"/></div><div className="promo-shade"/>
    <div className="promo-content reveal"><div className="eyebrow eyebrow-white"><span/>{eyebrow}</div><h2>{title}<br/><em>{accent}</em></h2><p>{text}</p><a className="pill-button" href="#get-started">{action}<ArrowUpRight size={17}/></a></div>
    <div className="promo-index">KIZZPAY <span> / </span> {id.toUpperCase()}</div>
  </section>;
}

export default function Home() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeFaq, setActiveFaq] = useState(-1);
  const [amount, setAmount] = useState("100");
  const [rate, setRate] = useState("1480");
  const [activePromo, setActivePromo] = useState(0);
  const [promoPaused, setPromoPaused] = useState(false);
  const touchStartX = useRef<number | null>(null);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (entry.isIntersecting) { entry.target.classList.add("visible"); observer.unobserve(entry.target); }
    }), { threshold: 0.12 });
    document.querySelectorAll(".reveal").forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (promoPaused) return;
    const timer = window.setTimeout(() => setActivePromo((current) => (current + 1) % 5), 6500);
    return () => window.clearTimeout(timer);
  }, [promoPaused, activePromo]);
  const closeMenu = () => setMenuOpen(false);
  const converted = Number(amount || 0) * Number(rate || 0);

  return <main id="top">
    <div className="topline"><span className="live-dot"/> YOUR DIGITAL WORLD, ALL IN ONE PLACE <a href="#services">Explore KizzPay <ArrowUpRight size={13}/></a></div>
    <header className="site-header"><nav className="nav-shell"><Logo/><div className={`nav-links ${menuOpen ? "open" : ""}`}>
      <a href="#services" onClick={closeMenu}>Products <ChevronDown size={13}/></a><a href="#how-it-works" onClick={closeMenu}>How it works</a><a href="#why-kizzpay" onClick={closeMenu}>Why KizzPay</a><a href="#faq" onClick={closeMenu}>FAQs</a>
    </div><div className="nav-right"><a className="login" href="/login">Log in</a><a className="nav-signup" href="/signup">Get started <ArrowUpRight size={15}/></a><button className="menu-toggle" onClick={() => setMenuOpen(!menuOpen)} aria-label="Toggle menu">{menuOpen ? <X/> : <Menu/>}</button></div></nav></header>

    <section className="hero-mosaic">
      <div className="hero-copy reveal"><div className="eyebrow"><span/> THE DIGITAL WORLD, SIMPLIFIED</div><h1>Everything<br/>digital. <em>One place.</em></h1><p>From global connectivity to gift cards and everyday digital services, discover a smarter way to get things done with KizzPay.</p><div className="hero-buttons"><a className="solid-button" href="#services">Explore services <ArrowRight size={17}/></a><a className="text-button" href="#how-it-works">See how it works <Play size={14}/></a></div><div className="hero-proof"><span className="proof-icon"><ShieldCheck/></span><span><b>One place for your digital essentials</b><small>Pay smart. Live better.</small></span></div></div>
      <PhonePreview/>
      <div className="testimonial-card testimonial-one reveal"><span className="quote-mark">“</span><p>My eSIM was ready before I even landed. So convenient.</p><div><b className="person person-green">N</b><span><strong>Nosa A.</strong><small>Travel connectivity</small></span></div></div>
      <div className="testimonial-card testimonial-two reveal"><span className="quote-mark">“</span><p>Gift cards and payments without jumping between apps.</p><div><b className="person person-pink">J</b><span><strong>Janet I.</strong><small>KizzPay community</small></span></div></div>
      <div className="testimonial-card testimonial-three reveal"><span className="quote-mark">“</span><p>Everything I need, organised in one simple place.</p><div><b className="person person-yellow">D</b><span><strong>Daniel T.</strong><small>Digital services</small></span></div></div>
      <div className="hero-caption">A BETTER WAY TO MOVE THROUGH YOUR DIGITAL WORLD <ArrowUpRight size={13}/></div>
    </section>

    <section className="service-intro" id="services"><div className="section-topline"><span>01 / EXPLORE KIZZPAY</span><span>THE SERVICES YOU NEED, IN ONE PLACE</span></div><div className="service-heading reveal"><h2>One destination.<br/><em>More possibilities.</em></h2><p>Explore a growing collection of digital services, thoughtfully brought together to make everyday tasks feel simpler.</p></div><div className="service-grid">{services.map((service, index) => { const Icon = service.icon; return <a className={`service-tile ${service.tint} reveal`} href="#get-started" key={service.title}><div className="tile-top"><span>{service.tag}</span><b>0{index + 1}</b></div><div className="tile-icon"><Icon/></div><h3>{service.title}</h3><p>{service.text}</p><span className="tile-link">Explore service <ArrowUpRight size={15}/></span></a>; })}</div></section>

    <section className="promo-carousel" aria-label="Explore KizzPay services" onMouseEnter={() => setPromoPaused(true)} onMouseLeave={() => setPromoPaused(false)} onFocus={() => setPromoPaused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setPromoPaused(false); }} onTouchStart={(event) => { touchStartX.current = event.touches[0]?.clientX ?? null; setPromoPaused(true); }} onTouchEnd={(event) => { const start = touchStartX.current; const end = event.changedTouches[0]?.clientX; if (start !== null && end !== undefined && Math.abs(end - start) > 45) setActivePromo((current) => (end < start ? (current + 1) % 5 : (current + 4) % 5)); touchStartX.current = null; setPromoPaused(false); }}>
      <div className="promo-carousel-viewport">
        <div className="promo-carousel-track" style={{ transform: `translateX(-${activePromo * 100}%)` }}>
          <PromoSection id="virtual-numbers" eyebrow="GLOBAL CONNECTION, MADE SIMPLE" title="Virtual numbers for fast," accent="global sign-ups." text="Explore international numbers for supported services and stay connected across borders with a simple digital experience." action="Explore virtual numbers" image="/images/wallet-card.png" imageAlt="KizzPay digital wallet artwork"/>
          <PromoSection id="esim" eyebrow="TRAVEL LIGHT. STAY CONNECTED." title="Get mobile data." accent="No physical SIM." text="Discover digital connectivity for your next trip. Find a plan for supported destinations and keep your world within reach." action="Explore global eSIMs" image="/images/kizzpay-brand.png" imageAlt="KizzPay brand campaign artwork" theme="light" reverse/>
          <PromoSection id="gift-cards" eyebrow="THE GIFT CARD MARKETPLACE" title="Buy and sell gift cards" accent="with ease today." text="Discover a more straightforward gift card experience, with popular brands and a guided process from start to finish." action="Buy & sell gift cards" image="/images/gift-cards.png" imageAlt="KizzPay gift cards promotional artwork"/>
          <PromoSection id="social" eyebrow="MAKE YOUR PRESENCE COUNT" title="Buy and boost your" accent="social presence." text="Explore digital services designed to help you manage and support your online presence." action="Explore social services" image="/images/bonus-rewards.png" imageAlt="KizzPay bonus and rewards promotional artwork" theme="light" reverse/>
          <PromoSection id="bill-payments" eyebrow="EVERYDAY PAYMENTS, SIMPLIFIED" title="Pay electricity, airtime" accent="and more in one place." text="Take care of supported everyday payments through a clear, convenient digital experience." action="Explore bill payments" image="/images/wallet-card.png" imageAlt="KizzPay wallet artwork"/>
        </div>
      </div>
      <button className="promo-arrow promo-prev" type="button" aria-label="Previous slide" onClick={() => setActivePromo((current) => (current + 4) % 5)}><ChevronLeft/></button>
      <button className="promo-arrow promo-next" type="button" aria-label="Next slide" onClick={() => setActivePromo((current) => (current + 1) % 5)}><ChevronRight/></button>
      <div className="promo-controls"><div className="promo-dots" role="tablist" aria-label="Choose promotional slide">{["Virtual numbers", "eSIM", "Gift cards", "Social services", "Bill payments"].map((label, index) => <button key={label} type="button" role="tab" aria-label={`Show ${label}`} aria-selected={activePromo === index} className={`promo-dot ${activePromo === index ? "active" : ""}`} onClick={() => setActivePromo(index)}/>)}</div><span className="promo-counter">0{activePromo + 1} <i>/</i> 05</span></div>
      <div className="promo-progress" key={activePromo}><span style={{ animationPlayState: promoPaused ? "paused" : "running" }}/></div>
    </section>

    <section className="conversion-section" id="tools"><div className="conversion-copy reveal"><div className="eyebrow"><span/> A LITTLE MORE CONTROL</div><h2>Know your numbers.<br/><em>Make informed moves.</em></h2><p>Preview a simple currency conversion. The displayed rate is illustrative only and is not a live quote.</p><div className="tool-note"><ShieldCheck size={17}/> Always review the confirmed rate before a transaction.</div></div><div className="converter-card reveal"><div className="converter-head"><span>QUICK CONVERTER</span><span className="demo-pill">DEMO</span></div><label>YOU SEND</label><div className="converter-input"><input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" aria-label="Amount in USD"/><span><b className="flag-us">$</b> USD <ChevronDown size={14}/></span></div><div className="rate-line"><span>Illustrative rate</span><b>1 USD = ₦{Number(rate || 0).toLocaleString("en-NG")}</b></div><label>YOU RECEIVE</label><div className="converter-output"><strong>₦{converted.toLocaleString("en-NG", { maximumFractionDigits: 2 })}</strong><span><b className="flag-ng">₦</b> NGN</span></div><div className="converter-foot"><span>Indicative calculation only</span><LockKeyhole size={14}/></div></div></section>

    <section className="how-section" id="how-it-works"><div className="section-topline"><span>02 / HOW IT WORKS</span><span>STRAIGHTFORWARD FROM THE START</span></div><div className="how-heading reveal"><div><div className="eyebrow"><span/> YOUR KIZZPAY JOURNEY</div><h2>Three steps.<br/><em>One smoother experience.</em></h2></div><p>Getting started should feel simple. Find what you need, follow the guided process and keep your digital essentials close.</p></div><div className="steps-row"><article className="step-card reveal"><span className="step-number">01</span><div className="step-icon"><Smartphone/></div><h3>Create your account</h3><p>Set up your KizzPay profile and get ready to explore.</p><ArrowUpRight className="step-arrow"/></article><article className="step-card reveal"><span className="step-number">02</span><div className="step-icon"><Globe2/></div><h3>Choose your service</h3><p>Find connectivity, gift cards, payments and more.</p><ArrowUpRight className="step-arrow"/></article><article className="step-card reveal"><span className="step-number">03</span><div className="step-icon"><Zap/></div><h3>Follow the steps</h3><p>Complete the guided process and manage your activity.</p><ArrowUpRight className="step-arrow"/></article></div></section>

    <section className="why-section" id="why-kizzpay"><div className="why-image"><Image src="/images/bonus-rewards.png" alt="KizzPay rewards" fill sizes="50vw"/></div><div className="why-copy reveal"><div className="eyebrow eyebrow-white"><span/> THE KIZZPAY DIFFERENCE</div><h2>Your digital world,<br/><em>working together.</em></h2><p>Less switching. More clarity. KizzPay brings useful digital services into one considered experience.</p><div className="why-points"><span><Check/> A growing range of services</span><span><Check/> A clear, guided experience</span><span><Check/> Built with security in mind</span></div><a className="pill-button" href="#services">Discover KizzPay <ArrowUpRight size={16}/></a></div></section>

    <section className="faq-section" id="faq"><div className="faq-heading reveal"><div className="eyebrow"><span/> NEED A HAND?</div><h2>Frequently asked <em>questions.</em></h2><p>You have questions. We've got the starting points.</p></div><div className="faq-list">{faqs.map(([question, answer], index) => <div className={`faq-item ${activeFaq === index ? "active" : ""}`} key={question}><button onClick={() => setActiveFaq(activeFaq === index ? -1 : index)} aria-expanded={activeFaq === index}><span>{question}</span><i><ChevronDown/></i></button><div className="faq-answer"><p>{answer}</p></div></div>)}</div></section>

    <section className="join-section" id="get-started"><div className="join-orb"/><div className="join-content reveal"><div className="eyebrow eyebrow-white"><span/> YOUR NEXT STEP STARTS HERE</div><h2>Join us at <em>KizzPay.</em></h2><p>We're bringing useful digital services together to make everyday online experiences simpler. Discover what's possible with KizzPay.</p><a className="join-button" href="#services">Get started <ArrowUpRight size={17}/></a></div><div className="join-mark"><Image src="/images/kizzpay-mark.png" alt="KizzPay" width={210} height={210}/></div></section>

    <footer className="footer"><div className="footer-main"><div className="footer-about"><Logo/><p>Pay Smart. Live Better.<br/>Your digital world, all in one place.</p><div className="socials"><a href="#" aria-label="Instagram"><Instagram/></a><a href="#" aria-label="Facebook"><Facebook/></a><a href="#" aria-label="X"><Twitter/></a><a href="#" aria-label="YouTube"><Youtube/></a></div></div><div className="footer-col"><b>Explore</b><a href="#services">Products</a><a href="#how-it-works">How it works</a><a href="#why-kizzpay">Why KizzPay</a><a href="#faq">FAQs</a></div><div className="footer-col"><b>Our services</b><a href="#virtual-numbers">Virtual numbers</a><a href="#esim">Global eSIMs</a><a href="#gift-cards">Gift cards</a><a href="#bill-payments">Bill payments</a></div><div className="footer-col"><b>Get in touch</b><a href="#get-started">Customer support</a><a href="#get-started">Partnerships</a><a href="#get-started">Contact us</a><a href="#get-started">Get started</a></div><div className="footer-help"><Headphones/><span><b>Need help?</b><small>We're here to help you find your way.</small></span><ArrowUpRight/></div></div><div className="footer-bottom"><span>© {new Date().getFullYear()} KizzPay. All rights reserved.</span><span>PAY SMART. LIVE BETTER.</span><div><a href="#">Privacy</a><a href="#">Terms</a></div></div></footer>
  </main>;
}
