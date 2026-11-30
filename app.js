/* Envision web app. One file, no framework: light and fast.
 *
 * Screens: Sign in → groups (upright) or the guide (sideways / wide screens) → channels → player.
 * Also Search, Sports (live scores, your teams, every channel showing a game) and Settings.
 * The Xtream server and its streams are reached through the relay (config.js → RELAY).
 */
"use strict";

const CFG = window.ENVISION || {};
const RELAY = (CFG.RELAY || "").replace(/\/$/, "");
const $app = document.getElementById("app");

// ------------------------------------------------------------------ small helpers
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = {
  get(k, d) { try { const v = localStorage.getItem("env." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("env." + k, JSON.stringify(v)); } catch { /* full or private */ } },
  del(k) { try { localStorage.removeItem("env." + k); } catch { /* ignore */ } },
};
const now = () => Date.now();
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 2600);
}
function b64(s) {
  if (!s) return "";
  try {
    const bin = atob(s);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return /[\u0000-\u0008\u000e-\u001f]/.test(text) ? s : text.trim();
  } catch { return s; }
}
function logoBox(url, name, cls = "") {
  const txt = esc((name || "").replace(/^[A-Z]{2,4}\s*[|:]\s*/, "").slice(0, 10));
  return `<div class="logo-box ${cls}">${url ? `<img loading="lazy" src="${esc(url)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'txt',textContent:'${txt.replace(/'/g, "")}'}))">` : `<div class="txt">${txt}</div>`}</div>`;
}

// ------------------------------------------------------------------ state
const S = {
  creds: ls.get("creds", null),
  account: null,
  cats: [],
  byCat: new Map(),         // category id → channels
  all: null,                // every channel (loaded when needed)
  favs: ls.get("favs", []), // channel objects
  recents: ls.get("recents", []),
  size: ls.get("size", "normal"),
  sportsOn: ls.get("sportsOn", true),
  adultPin: ls.get("adultPin", ""),
  adultOpen: false,
  teams: ls.get("teams", []),
  pinned: ls.get("pinned", null),
  lastGroup: ls.get("lastGroup", null),
  stack: [],                // screens open over the home screen
  playing: null, previous: null, second: null,
};
const FAV = "fav", REC = "rec", SPORTS = "sports";
const ADULT = /\b(adult|xxx|18\+|porn|for adults)\b/i;
const isAdultCat = (c) => ADULT.test(c?.category_name || "");

function applySize() {
  document.documentElement.className = S.size === "large" ? "size-large" : S.size === "xl" ? "size-xl" : "";
}
applySize();

// ------------------------------------------------------------------ Xtream API (through the relay)
async function api(action, params = {}) {
  if (!RELAY || RELAY.includes("YOUR-SUBDOMAIN")) throw new Error("The relay address isn't set in config.js yet.");
  const q = new URLSearchParams({ username: S.creds.u, password: S.creds.p, ...(action ? { action } : {}), ...params });
  const r = await fetch(`${RELAY}/api?${q}`);
  if (r.status === 401 || r.status === 403) throw new Error("The server refused the sign-in. Check your username and password.");
  if (!r.ok) throw new Error(`Server error (${r.status}).`);
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error("Unexpected answer from the server."); }
}
const chan = (s) => ({ id: +s.stream_id, name: s.name || "", logo: s.stream_icon || "", cat: String(s.category_id ?? ""), num: +s.num || 0 });

async function loadCategories() {
  const cats = await api("get_live_categories");
  S.cats = Array.isArray(cats) ? cats.map((c) => ({ category_id: String(c.category_id), category_name: c.category_name || "" })) : [];
}
async function channelsOf(catId) {
  if (catId === FAV) return S.favs;
  if (catId === REC) return S.recents;
  if (S.byCat.has(catId)) return S.byCat.get(catId);
  if (S.all) {
    const list = S.all.filter((c) => c.cat === catId);
    S.byCat.set(catId, list);
    return list;
  }
  const list = (await api("get_live_streams", { category_id: catId }) || []).map(chan);
  S.byCat.set(catId, list);
  return list;
}
let allPromise = null;
function allChannels() {
  if (S.all) return Promise.resolve(S.all);
  if (!allPromise) {
    allPromise = api("get_live_streams").then((a) => {
      const hidden = new Set(S.cats.filter(isAdultCat).map((c) => c.category_id));
      S.all = (Array.isArray(a) ? a : []).map(chan).filter((c) => S.adultOpen || !hidden.has(c.cat));
      return S.all;
    }).catch((e) => { allPromise = null; throw e; });
  }
  return allPromise;
}
function streamUrl(id, ext = "m3u8") {
  const u = new URL(CFG.SERVER || "https://4d4d.fans:2096");
  const direct = `${u.origin}/live/${encodeURIComponent(S.creds.u)}/${encodeURIComponent(S.creds.p)}/${id}.${ext}`;
  return `${RELAY}/s?u=${encodeURIComponent(direct)}`;
}

// ------------------------------------------------------------------ guide data (a day per channel, cached 30 min)
const EPG = new Map();
const epgQueue = [];
let epgBusy = 0;
function epgOf(id) { const e = EPG.get(id); return e && now() - e.at < 30 * 60e3 ? e.list : null; }
function loadEpg(id) {
  const e = EPG.get(id);
  if (e && (e.pending || now() - e.at < 30 * 60e3)) return e.pending || Promise.resolve(e.list);
  const p = new Promise((resolve) => { epgQueue.push({ id, resolve }); pumpEpg(); });
  EPG.set(id, { at: 0, list: e?.list || [], pending: p });
  return p;
}
function pumpEpg() {
  while (epgBusy < 6 && epgQueue.length) {
    const { id, resolve } = epgQueue.shift();
    epgBusy++;
    api("get_simple_data_table", { stream_id: id }).then((d) => {
      const raw = d?.epg_listings || [];
      const list = raw.map((p) => ({
        start: +p.start_timestamp * 1000 || Date.parse(p.start),
        end: +p.stop_timestamp * 1000 || Date.parse(p.end || p.stop),
        title: b64(p.title), desc: b64(p.description),
      })).filter((p) => p.end > p.start && p.end > now() - 6 * 3600e3).sort((a, b) => a.start - b.start);
      const dedup = list.filter((p, i) => i === 0 || p.start >= list[i - 1].end - 60e3);
      EPG.set(id, { at: now(), list: dedup });
      resolve(dedup);
    }).catch(() => { EPG.set(id, { at: now() - 25 * 60e3, list: [] }); resolve([]); })
      .finally(() => { epgBusy--; pumpEpg(); });
  }
}
function nowNext(id) {
  const list = epgOf(id) || EPG.get(id)?.list || [];
  const t = now();
  const i = list.findIndex((p) => p.start <= t && p.end > t);
  return { now: i >= 0 ? list[i] : null, next: i >= 0 ? list[i + 1] : list.find((p) => p.start > t) || null };
}

// ------------------------------------------------------------------ favourites, recents
const isFav = (id) => S.favs.some((c) => c.id === id);
function toggleFav(c) {
  S.favs = isFav(c.id) ? S.favs.filter((x) => x.id !== c.id) : [...S.favs, c];
  ls.set("favs", S.favs);
  toast(isFav(c.id) ? "Added to Favourites" : "Removed from Favourites");
}
function addRecent(c) {
  S.recents = [c, ...S.recents.filter((x) => x.id !== c.id)].slice(0, 30);
  ls.set("recents", S.recents);
}

// ------------------------------------------------------------------ navigation (browser Back closes the top screen)
function push(screen) {
  S.stack.push(screen);
  history.pushState({ depth: S.stack.length }, "");
  render();
}
function back() { if (S.stack.length) history.back(); }
window.addEventListener("popstate", (e) => {
  const depth = e.state?.depth || 0;
  while (S.stack.length > depth) {
    const top = S.stack.pop();
    if (top.type === "player") stopPlayer();
  }
  // Back on the guide (nothing open over it): show the groups. Back again leaves the app.
  if (depth === 0 && e.state?.root) {
    if (guide.forced && !home.guideMode()) { guide.forced = false; history.pushState({ depth: 0 }, ""); }
    else if (home.guideMode() && !home.drawer) { home.drawer = true; history.pushState({ depth: 0 }, ""); }
  }
  render();
});
history.replaceState({ depth: 0, root: true }, "");
history.pushState({ depth: 0 }, "");

// ------------------------------------------------------------------ rendering
function render() {
  if (!S.creds || !S.account) return renderLogin();
  const top = S.stack[S.stack.length - 1];
  if (top?.type === "player") return; // the player draws itself over everything
  $app.innerHTML = "";
  if (!top) return home.render();
  if (top.type === "channels") return renderChannels(top.cat);
  if (top.type === "search") return renderSearch();
  if (top.type === "settings") return renderSettings(top.section);
  if (top.type === "sports") return renderSports(top);
}
window.addEventListener("resize", () => {
  const mode = home.guideMode();
  if (mode !== home.lastMode && !S.stack.length) render();
  home.lastMode = mode;
});

// ------------------------------------------------------------------ sign in
function renderLogin(error = "") {
  $app.innerHTML = `
  <div class="login">
    <img class="logo" src="logo_square.png" alt="Envision">
    <h2>Sign in</h2>
    <div class="dim">Use the username and password from your provider.</div>
    <label class="field">👤<input id="u" autocomplete="username" placeholder="Username" value="${esc(S.creds?.u || "")}"></label>
    <label class="field">🔑<input id="p" type="password" autocomplete="current-password" placeholder="Password"><button class="icon-btn" id="eye" type="button" aria-label="Show password">👁</button></label>
    ${error ? `<div class="error">${esc(error)}</div>` : ""}
    <button class="btn primary" id="go">Sign in</button>
    <img class="banner" src="order_now.png" alt="Order now" id="order" style="max-width:360px;margin-top:1rem">
  </div>`;
  const go = async () => {
    const u = document.getElementById("u").value.trim(), p = document.getElementById("p").value;
    if (!u || !p) return;
    const btn = document.getElementById("go");
    btn.disabled = true; btn.textContent = "Signing in…";
    S.creds = { u, p };
    try { await signIn(); } catch (e) { S.creds = null; renderLogin(e.message); }
  };
  document.getElementById("go").onclick = go;
  document.getElementById("p").onkeydown = (e) => { if (e.key === "Enter") go(); };
  document.getElementById("eye").onclick = () => { const p = document.getElementById("p"); p.type = p.type === "password" ? "text" : "password"; };
  document.getElementById("order").onclick = () => window.open(CFG.RENEW_URL, "_blank", "noopener");
}

async function signIn() {
  const info = await api(null);
  const ui = info?.user_info;
  if (!ui || String(ui.auth) !== "1") throw new Error("Wrong username or password.");
  if (ui.status && ui.status !== "Active") throw new Error(`Your account is ${ui.status.toLowerCase()}. Renew it to keep watching.`);
  S.account = ui;
  ls.set("creds", S.creds);
  await loadCategories();
  render();
  if (S.pinned) pinned.start();
  if (!ls.get("sportsAsked", false)) { ls.set("sportsAsked", true); askSports(); }
}

function askSports() {
  dialog(`<h3>Set up Sports?</h3><div class="dim">Live scores, your teams and every channel showing a game. You can change this later in Settings.</div>`,
    [["Turn off Sports", () => { S.sportsOn = false; ls.set("sportsOn", false); render(); }], ["Pick teams", () => push({ type: "sports", tab: "teams" }), true]]);
}

// ------------------------------------------------------------------ home: groups (upright) or the guide (sideways / wide)
const home = {
  drawer: false,
  lastMode: null,
  guideMode: () => innerWidth > innerHeight && innerWidth >= 640,
  render() {
    home.lastMode = home.guideMode();
    if (home.guideMode() || guide.forced) return guide.render();
    renderGroups();
  },
};

function groupRows() {
  const rows = [];
  if (S.sportsOn) rows.push({ id: SPORTS, name: "Sports", icon: "🏆", meta: "Live scores, your teams, standings" });
  rows.push({ id: FAV, name: "Favourites", icon: "★", meta: `${S.favs.length} channel${S.favs.length === 1 ? "" : "s"}` });
  rows.push({ id: REC, name: "Recents", icon: "🕘", meta: "Channels you watched last" });
  for (const c of S.cats) {
    if (isAdultCat(c) && !S.adultPin) continue;
    rows.push({ id: c.category_id, name: c.category_name, icon: (c.category_name.trim()[0] || "•").toUpperCase(), adult: isAdultCat(c) });
  }
  return rows;
}
function openGroup(id) {
  if (id === SPORTS) return push({ type: "sports", tab: "now" });
  const cat = S.cats.find((c) => c.category_id === id);
  const go = () => { S.lastGroup = id; ls.set("lastGroup", id); push({ type: "channels", cat: id }); };
  if (cat && isAdultCat(cat) && !S.adultOpen) return askPin(go);
  go();
}

function renderGroups() {
  $app.innerHTML = `
  <div class="topbar"><img class="brand" src="header_logo.png" alt="Envision"><h1></h1>
    <button class="icon-btn" data-a="search" aria-label="Search">🔍</button>
    <button class="icon-btn" data-a="settings" aria-label="Settings">⚙</button></div>
  <div class="page">
    <div class="hint-card" data-a="guide"><span style="font-size:1.4rem">📱</span><div class="grow"><b>Turn your phone sideways for the full guide</b><div class="small dim">Or tap here</div></div><span class="chev">›</span></div>
    <div class="list">${groupRows().map((g) => `
      <div class="row" data-g="${esc(g.id)}"><div class="badge">${esc(g.icon)}</div><div class="grow"><div class="title">${esc(g.name)}${g.adult ? " 🔒" : ""}</div>${g.meta ? `<div class="meta">${esc(g.meta)}</div>` : ""}</div><span class="chev">›</span></div>`).join("")}
    </div>
  </div>`;
  $app.onclick = (e) => {
    const g = e.target.closest("[data-g]");
    if (g) return openGroup(g.dataset.g);
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "search") push({ type: "search" });
    if (a === "settings") push({ type: "settings" });
    if (a === "guide") { guide.forced = true; guide.render(); }
  };
  pinned.draw();
}

// ------------------------------------------------------------------ channel list
async function renderChannels(catId) {
  const name = catId === FAV ? "Favourites" : catId === REC ? "Recents" : S.cats.find((c) => c.category_id === catId)?.category_name || "";
  $app.innerHTML = `<div class="topbar"><button class="nav-btn" data-a="back" aria-label="Back">‹</button><h1>${esc(name)}<div class="sub" id="cnt">Loading…</div></h1>
    <button class="icon-btn" data-a="search" aria-label="Search">🔍</button></div><div class="page"><div class="list" id="chs"></div></div>`;
  $app.onclick = onListClick;
  let list;
  try { list = await channelsOf(catId); } catch (e) { document.getElementById("cnt").textContent = e.message; return; }
  if (S.stack[S.stack.length - 1]?.cat !== catId) return;
  document.getElementById("cnt").textContent = `${list.length} channel${list.length === 1 ? "" : "s"}`;
  const box = document.getElementById("chs");
  if (!list.length) { box.innerHTML = `<div class="empty">${catId === FAV ? "Tap ☆ on any channel to add it here." : "Nothing here yet."}</div>`; return; }
  box.innerHTML = list.map((c, i) => channelRow(c, i)).join("");
  box._list = list;
  observeRows(box);
  pinned.draw();
}
function channelRow(c, i) {
  const nn = nowNext(c.id);
  const pct = nn.now ? Math.min(100, (now() - nn.now.start) / (nn.now.end - nn.now.start) * 100) : 0;
  return `<div class="row" data-i="${i}" data-id="${c.id}">${logoBox(c.logo, c.name)}
    <div class="grow"><div class="title">${esc(c.name)}</div>
      <div class="meta now">${nn.now ? esc(nn.now.title) : "&nbsp;"}</div>
      <div class="progress"><i style="width:${pct}%"></i></div>
      <div class="meta next">${nn.next ? `Next ${fmtTime(nn.next.start)} · ${esc(nn.next.title)}` : ""}</div></div>
    <button class="star ${isFav(c.id) ? "on" : ""}" data-star="${i}" aria-label="Favourite">${isFav(c.id) ? "★" : "☆"}</button></div>`;
}
function observeRows(box) {
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      const i = +en.target.dataset.i, c = box._list[i];
      loadEpg(c.id).then(() => { if (en.target.isConnected) en.target.outerHTML = channelRow(c, i); });
    }
  }, { rootMargin: "300px" });
  box.querySelectorAll(".row").forEach((r) => io.observe(r));
}
function onListClick(e) {
  const a = e.target.closest("[data-a]")?.dataset.a;
  if (a === "back") return back();
  if (a === "search") return push({ type: "search" });
  const box = e.target.closest("[id=chs],[id=res]");
  const star = e.target.closest("[data-star]");
  if (star && box) { const c = box._list[+star.dataset.star]; toggleFav(c); star.classList.toggle("on", isFav(c.id)); star.textContent = isFav(c.id) ? "★" : "☆"; return; }
  const row = e.target.closest("[data-i]");
  if (row && box) play(box._list[+row.dataset.i], box._list);
}
// Hold a channel (or right-click): its options and what's coming up.
document.addEventListener("contextmenu", (e) => {
  const row = e.target.closest("[data-i]");
  const box = row?.closest("[id=chs],[id=res]");
  if (!row || !box) return;
  e.preventDefault();
  channelSheet(box._list[+row.dataset.i], box._list);
});

function channelSheet(c, list) {
  const items = (epgOf(c.id) || []).filter((p) => p.end > now()).slice(0, 8);
  sheet(`<div style="display:flex;gap:.8rem;align-items:center">${logoBox(c.logo, c.name)}<h3 style="margin:0">${esc(c.name)}</h3></div>
    <div class="game-btns"><button class="btn primary" data-s="watch">▶ Watch</button><button class="btn" data-s="fav">${isFav(c.id) ? "★ Remove favourite" : "☆ Favourite"}</button></div>
    ${items.length ? `<div class="section-label">Coming up</div>${items.map((p) => `<div class="kv"><div class="k">${p.start <= now() ? '<span style="color:var(--live);font-weight:700">NOW</span>' : fmtTime(p.start)}</div><div><b>${esc(p.title)}</b><div class="small dim">${esc(p.desc).slice(0, 160)}</div></div></div>`).join("")}` : ""}`,
  (k, close) => { close(); if (k === "watch") play(c, list); if (k === "fav") toggleFav(c); });
  loadEpg(c.id);
}

// ------------------------------------------------------------------ the guide
const guide = {
  forced: false,
  start: 0,
  list: [],
  cat: null,
  render() {
    const cat = guide.cat || S.lastGroup || S.cats.find((c) => !isAdultCat(c))?.category_id || FAV;
    guide.cat = cat;
    const name = cat === FAV ? "Favourites" : cat === REC ? "Recents" : S.cats.find((c) => c.category_id === cat)?.category_name || "";
    guide.start = Math.floor((now() - 30 * 60e3) / (30 * 60e3)) * 30 * 60e3;
    const slots = 24; // 12 hours
    const times = Array.from({ length: slots }, (_, i) => `<div class="t">${fmtTime(guide.start + i * 30 * 60e3)}</div>`).join("");
    $app.innerHTML = `<div class="guide">
      <div class="guide-head"><button class="nav-btn" data-a="drawer" aria-label="Groups">☰</button><span class="grp" data-a="drawer">${esc(name)}</span><span class="spacer"></span>
        ${guide.forced ? `<button class="icon-btn" data-a="list" aria-label="List view" title="List view">☷</button>` : ""}
        <button class="icon-btn" data-a="search" aria-label="Search">🔍</button><button class="icon-btn" data-a="settings" aria-label="Settings">⚙</button></div>
      <div class="guide-scroll" id="gs"><div class="guide-grid" id="gg"><div class="g-times"><div class="corner"></div>${times}</div><div id="rows"><div class="empty">Loading…</div></div><div class="now-line" id="nl"></div></div></div>
      <button class="btn small-btn g-now-btn" data-a="now">◉ Now</button></div>
      ${home.drawer ? guide.drawerHtml() : ""}`;
    $app.onclick = guide.onClick;
    guide.fill(cat);
    pinned.draw();
  },
  drawerHtml() {
    return `<div class="drawer-back" data-a="closedrawer"></div><div class="drawer">
      <div class="tools"><button class="icon-btn" data-a="search">🔍</button><button class="icon-btn" data-a="settings">⚙</button></div>
      ${groupRows().map((g) => `<div class="item ${g.id === guide.cat ? "on" : ""}" data-g="${esc(g.id)}">${g.id === SPORTS || g.id === FAV || g.id === REC ? esc(g.icon) + " " : ""}${esc(g.name)}${g.adult ? " 🔒" : ""}</div>`).join("")}</div>`;
  },
  async fill(cat) {
    let list;
    try { list = await channelsOf(cat); } catch (e) { document.getElementById("rows").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (guide.cat !== cat || !document.getElementById("rows")) return;
    guide.list = list;
    const rows = document.getElementById("rows");
    if (!list.length) { rows.innerHTML = `<div class="empty">${cat === FAV ? "No favourites yet." : "No channels."}</div>`; return; }
    rows.innerHTML = list.map((c, i) => `<div class="g-row" data-r="${i}"><div class="g-chan" data-play="${i}">${logoBox(c.logo, c.name)}<div class="nm">${esc(c.name)}</div></div><div class="g-progs" style="width:calc(var(--slot) * 24)"></div></div>`).join("");
    const io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        const i = +en.target.dataset.r;
        loadEpg(list[i].id).then(() => guide.drawRow(en.target, list[i]));
      }
    }, { root: document.getElementById("gs"), rootMargin: "400px" });
    rows.querySelectorAll(".g-row").forEach((r) => io.observe(r));
    // A show that started before the left edge keeps its title in view.
    const gs = document.getElementById("gs");
    let raf = 0;
    gs.addEventListener("scroll", () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; guide.stickTitles(); }); }, { passive: true });
    guide.placeNow(true);
  },
  drawRow(row, c) {
    if (!row.isConnected) return;
    const box = row.querySelector(".g-progs");
    const slotPx = box.offsetWidth / 24, msPx = slotPx / (30 * 60e3), end = guide.start + 24 * 30 * 60e3, t = now();
    const progs = (epgOf(c.id) || []).filter((p) => p.end > guide.start && p.start < end);
    if (!progs.length) { box.innerHTML = `<div class="g-p none" style="left:0;width:${box.offsetWidth}px" data-play="${row.dataset.r}"><div class="ti">No details</div></div>`; return; }
    box.innerHTML = progs.map((p, j) => {
      const l = Math.max(0, (p.start - guide.start) * msPx), w = Math.max(8, (Math.min(p.end, end) - Math.max(p.start, guide.start)) * msPx);
      const live = p.start <= t && p.end > t;
      return `<div class="g-p ${live ? "now" : ""}" style="left:${l}px;width:${w}px" data-prog="${row.dataset.r}:${j}"><div class="ti">${esc(p.title)}</div><div class="tm">${fmtTime(p.start)} – ${fmtTime(p.end)}</div></div>`;
    }).join("");
    box._progs = progs;
    guide.stickTitles();
  },
  stickTitles() {
    const gs = document.getElementById("gs");
    if (!gs) return;
    const x = gs.scrollLeft, top = gs.scrollTop - 200, bottom = gs.scrollTop + gs.clientHeight + 200;
    for (const row of document.querySelectorAll(".g-row")) {
      if (row.offsetTop < top || row.offsetTop > bottom) continue;
      for (const p of row.querySelectorAll(".g-p")) {
        const l = p.offsetLeft, w = p.offsetWidth;
        const shift = x > l && x < l + w - 60 ? x - l : 0;
        if ((p._shift || 0) !== shift) { p._shift = shift; p.style.paddingLeft = shift ? `calc(.55rem + ${shift}px)` : ""; }
      }
    }
  },
  placeNow(scroll) {
    const nl = document.getElementById("nl"), gs = document.getElementById("gs");
    if (!nl || !gs) return;
    const chanW = document.querySelector(".g-times .corner").offsetWidth;
    const slotW = document.querySelector(".g-times .t").offsetWidth;
    const x = chanW + (now() - guide.start) / (30 * 60e3) * slotW;
    nl.style.left = x + "px";
    if (scroll) { gs.scrollLeft = Math.max(0, x - chanW - slotW * 0.4); guide.stickTitles(); }
  },
  onClick(e) {
    const t = e.target;
    const g = t.closest("[data-g]");
    if (g) {
      const id = g.dataset.g;
      if (id === SPORTS) { home.drawer = false; return push({ type: "sports", tab: "now" }); }
      const cat = S.cats.find((c) => c.category_id === id);
      const go = () => { guide.cat = id; S.lastGroup = id; ls.set("lastGroup", id); home.drawer = false; guide.render(); };
      return cat && isAdultCat(cat) && !S.adultOpen ? askPin(go) : go();
    }
    const a = t.closest("[data-a]")?.dataset.a;
    if (a === "drawer") { home.drawer = true; return guide.render(); }
    if (a === "closedrawer") { home.drawer = false; return guide.render(); }
    if (a === "search") { home.drawer = false; return push({ type: "search" }); }
    if (a === "settings") { home.drawer = false; return push({ type: "settings" }); }
    if (a === "now") return guide.placeNow(true);
    if (a === "list") { guide.forced = false; return render(); }
    const pl = t.closest("[data-play]");
    if (pl) return play(guide.list[+pl.dataset.play], guide.list);
    const pr = t.closest("[data-prog]");
    if (pr) {
      const [ri, j] = pr.dataset.prog.split(":").map(Number);
      const c = guide.list[ri], p = pr.parentElement._progs[j];
      if (p.start <= now() && p.end > now()) return play(c, guide.list);
      return dialog(`<h3>${esc(p.title)}</h3><div class="dim small">${fmtTime(p.start)} – ${fmtTime(p.end)} · ${esc(c.name)}</div><p class="small">${esc(p.desc)}</p>`,
        [["Close", null], [`▶ Watch ${c.name.slice(0, 22)} now`, () => play(c, guide.list), true]]);
    }
  },
};
setInterval(() => { if (document.getElementById("nl")) guide.placeNow(false); }, 30e3);

// ------------------------------------------------------------------ the player
let hlsLib = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function attach(video, c) {
  if (video._hls) { video._hls.destroy(); video._hls = null; }
  const url = streamUrl(c.id, "m3u8");
  if (!window.Hls && !video.canPlayType("application/vnd.apple.mpegurl")) {
    hlsLib = hlsLib || loadScript("https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js");
    await hlsLib;
  }
  if (window.Hls && Hls.isSupported()) {
    const h = new Hls({ lowLatencyMode: false, backBufferLength: 30, maxBufferLength: 20, manifestLoadingMaxRetry: 3, levelLoadingMaxRetry: 4, fragLoadingMaxRetry: 6 });
    video._hls = h;
    h.loadSource(url);
    h.attachMedia(video);
    h.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR) h.recoverMediaError();
      else player.failed(video, c);
    });
  } else {
    video.src = url;
  }
  video.play().catch(() => { /* waits for a tap if the browser blocks sound */ });
}

const player = {
  layout: "single", // single · side · pip · stack
  controls: true,
  hideT: 0,
  list: [],
  el: null,
};
function play(c, list) {
  if (!c) return;
  if (S.playing && S.playing.id !== c.id) S.previous = S.playing;
  S.playing = c;
  player.list = list || player.list || [c];
  addRecent(c);
  if (S.stack[S.stack.length - 1]?.type !== "player") {
    S.stack.push({ type: "player" });
    history.pushState({ depth: S.stack.length }, "");
    player.build();
  }
  player.tune(c);
}
player.build = function () {
  document.querySelector(".player")?.remove();
  const el = document.createElement("div");
  el.className = "player";
  el.innerHTML = `<div class="screens"><video class="main audio" playsinline autoplay></video><video class="second hidden" playsinline autoplay muted></video></div>
    <div class="spinner" id="spin"></div><div class="p-msg hidden" id="pmsg"></div><div id="pc"></div>`;
  document.body.appendChild(el);
  player.el = el;
  const v = el.querySelector("video.main");
  ["waiting", "playing", "canplay"].forEach((ev) => v.addEventListener(ev, () => document.getElementById("spin")?.classList.toggle("hidden", ev !== "waiting")));
  el.addEventListener("click", (e) => {
    if (e.target.closest("[data-k]")) return player.key(e.target.closest("[data-k]").dataset.k);
    if (e.target.closest("video.second")) return player.swapAudio();
    player.controls = !player.controls;
    player.drawControls();
  });
  let y0 = null;
  el.addEventListener("touchstart", (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (y0 == null) return;
    const dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dy) > 80) player.key(dy < 0 ? "up" : "down");
    y0 = null;
  });
  player.layout = "single";
  player.drawControls();
  pinned.draw();
};
player.tune = function (c) {
  const v = player.el.querySelector("video.main");
  document.getElementById("pmsg").classList.add("hidden");
  document.getElementById("spin").classList.remove("hidden");
  attach(v, c);
  loadEpg(c.id).then(() => player.drawControls());
  player.drawControls();
};
player.failed = function (video, c) {
  if (video.classList.contains("main")) {
    document.getElementById("spin")?.classList.add("hidden");
    const m = document.getElementById("pmsg");
    m.classList.remove("hidden");
    m.innerHTML = `<b>${esc(c.name)} isn't playing right now.</b><div class="dim small" style="margin:.4rem 0 1rem">The channel may be down. Try again, or pick another.</div><button class="btn primary" data-k="retry">Try again</button>`;
  }
};
player.drawControls = function () {
  const pc = document.getElementById("pc");
  if (!pc) return;
  clearTimeout(player.hideT);
  const c = S.playing;
  if (!player.controls) { pc.innerHTML = `<button class="nav-btn p-back-only" data-k="back" aria-label="Back">‹</button>`; return; }
  const nn = nowNext(c.id);
  const pct = nn.now ? Math.min(100, (now() - nn.now.start) / (nn.now.end - nn.now.start) * 100) : 0;
  const multi = player.layout !== "single";
  pc.innerHTML = `<div class="p-top"><button class="nav-btn" data-k="back" aria-label="Back">‹</button>${logoBox(c.logo, c.name)}
      <div class="grow"><div class="ch">${esc(c.name)}</div><div class="show">${nn.now ? `${esc(nn.now.title)} · ${fmtTime(nn.now.start)} – ${fmtTime(nn.now.end)}` : ""}</div></div>
      <button class="icon-btn" data-k="fav" aria-label="Favourite">${isFav(c.id) ? "★" : "☆"}</button>
      <button class="icon-btn" data-k="full" aria-label="Full screen">⛶</button></div>
    <div class="p-bottom"><div class="p-bar"><i style="width:${pct}%"></i></div>
      <div class="p-keys">
        <button class="p-key" data-k="guide"><span class="ic">☷</span>Guide</button>
        <button class="p-key" data-k="last"><span class="ic">↺</span>Last</button>
        <button class="p-key" data-k="recents"><span class="ic">🕘</span>Recents</button>
        <button class="p-key" data-k="up"><span class="ic">▲</span>Ch +</button>
        <button class="p-key" data-k="down"><span class="ic">▼</span>Ch −</button>
        <button class="p-key" data-k="settings"><span class="ic">⚙</span>Settings</button>
        ${multi ? `
        <button class="p-key ${player.layout === "side" ? "on" : ""}" data-k="lay-side">▯▯ Side by side</button>
        <button class="p-key ${player.layout === "pip" ? "on" : ""}" data-k="lay-pip">▣ Picture-in-picture</button>
        <button class="p-key ${player.layout === "stack" ? "on" : ""}" data-k="lay-stack">▭ Top & bottom</button>
        <button class="p-key" data-k="multi">Change screen 2</button>
        <button class="p-key" data-k="single">✕ Single view</button>` : `<button class="p-key" data-k="multi"><span class="ic">⧉</span>Multiview</button>`}
      </div></div>`;
  player.hideT = setTimeout(() => { player.controls = false; player.drawControls(); }, 6000);
};
player.step = function (d) {
  const list = player.list?.length ? player.list : [S.playing];
  const i = list.findIndex((x) => x.id === S.playing.id);
  play(list[(i + d + list.length) % list.length], list);
};
player.key = function (k) {
  player.controls = true;
  switch (k) {
    case "back": return back();
    case "retry": return player.tune(S.playing);
    case "up": return player.step(-1);
    case "down": return player.step(1);
    case "last": return S.previous ? play(S.previous, player.list) : toast("No earlier channel yet");
    case "fav": toggleFav(S.playing); break;
    case "full": (document.fullscreenElement ? document.exitFullscreen() : player.el.requestFullscreen?.())?.catch?.(() => {}); break;
    case "guide": back(); setTimeout(() => { if (!home.guideMode()) guide.forced = true; render(); }, 60); return;
    case "recents": back(); setTimeout(() => { guide.cat = REC; if (!home.guideMode()) guide.forced = true; render(); }, 60); return;
    case "settings": back(); setTimeout(() => push({ type: "settings", section: "playback" }), 60); return;
    case "multi": return player.pickSecond();
    case "single": player.closeSecond(); break;
    default:
      if (k.startsWith("lay-")) { player.layout = k.slice(4); player.applyLayout(); }
  }
  player.drawControls();
};
player.applyLayout = function () {
  player.el.classList.remove("side", "pip", "stack");
  if (player.layout !== "single") player.el.classList.add(player.layout);
  player.el.querySelector("video.second").classList.toggle("hidden", player.layout === "single");
};
player.pickSecond = function () {
  const list = player.list.filter((c) => c.id !== S.playing.id).slice(0, 200);
  sheet(`<h3>Screen 2</h3><div class="dim small" style="margin-bottom:.6rem">Pick a second channel. Tap a screen to hear it.</div>
    <div class="list">${list.map((c, i) => `<div class="row" data-s="${i}">${logoBox(c.logo, c.name)}<div class="grow"><div class="title">${esc(c.name)}</div></div></div>`).join("")}</div>`,
  (k, close) => {
    close();
    const c = list[+k];
    S.second = c;
    if (player.layout === "single") player.layout = "side";
    player.applyLayout();
    attach(player.el.querySelector("video.second"), c);
    player.drawControls();
  });
};
player.closeSecond = function () {
  const v = player.el.querySelector("video.second");
  v._hls?.destroy(); v._hls = null; v.removeAttribute("src"); v.load();
  S.second = null;
  player.layout = "single";
  player.applyLayout();
  const m = player.el.querySelector("video.main");
  m.muted = false; m.classList.add("audio");
};
player.swapAudio = function () {
  const [a, b] = player.el.querySelectorAll("video");
  const toSecond = !a.muted;
  a.muted = toSecond; b.muted = !toSecond;
  a.classList.toggle("audio", !toSecond); b.classList.toggle("audio", toSecond);
};
function stopPlayer() {
  if (!player.el) return;
  player.el.querySelectorAll("video").forEach((v) => { v._hls?.destroy(); v.removeAttribute("src"); v.load(); });
  player.el.remove();
  player.el = null;
  clearTimeout(player.hideT);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
document.addEventListener("keydown", (e) => {
  if (!player.el || e.target.tagName === "INPUT") return;
  const map = { ArrowUp: "up", PageUp: "up", ArrowDown: "down", PageDown: "down", Backspace: "last", f: "full", g: "guide", m: "multi" };
  if (e.key === "Escape") return back();
  if (map[e.key]) { e.preventDefault(); player.key(map[e.key]); }
});

// ------------------------------------------------------------------ search
function renderSearch() {
  $app.innerHTML = `<div class="topbar"><button class="nav-btn" data-a="back" aria-label="Back">‹</button>
    <label class="search-field">🔍<input id="q" type="search" enterkeyhint="search" placeholder="Channels, shows, events, teams" autocomplete="off"></label></div>
    <div class="page"><div id="res"></div></div>`;
  $app.onclick = onListClick;
  const q = document.getElementById("q");
  q.focus();
  const res = document.getElementById("res");
  const show = (title, list) => {
    res.innerHTML = list.length ? `<div class="section-label">${esc(title)}</div><div class="list">${list.map((c, i) => channelRow(c, i)).join("")}</div>` : `<div class="empty">Nothing found.</div>`;
    res._list = list;
    res.id = "res";
    observeRows(res);
  };
  if (S.recents.length) show("Recent channels", S.recents);
  else res.innerHTML = `<div class="empty"><b>Search everything</b><br>Channel names, what's on and coming up, events and teams.</div>`;
  let t = 0;
  q.oninput = () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const text = q.value.trim().toLowerCase();
      if (text.length < 2) return S.recents.length ? show("Recent channels", S.recents) : (res.innerHTML = "");
      res.innerHTML = `<div class="empty">Searching…</div>`;
      let all;
      try { all = await allChannels(); } catch (e) { res.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
      const words = text.split(/\s+/);
      const hit = (s) => { const l = s.toLowerCase(); return words.every((w) => l.includes(w)); };
      // Channel names first, then channels whose guide (loaded so far) mentions it.
      const byName = all.filter((c) => hit(c.name)).slice(0, 80);
      const named = new Set(byName.map((c) => c.id));
      const byShow = all.filter((c) => !named.has(c.id) && (EPG.get(c.id)?.list || []).some((p) => p.end > now() && hit(p.title + " " + p.desc))).slice(0, 60);
      if (q.value.trim().toLowerCase() !== text) return;
      show(`${byName.length + byShow.length} result${byName.length + byShow.length === 1 ? "" : "s"}`, [...byName, ...byShow]);
    }, 250);
  };
}

// ------------------------------------------------------------------ settings
function renderSettings(section) {
  const sw = (on, key) => `<button class="switch ${on ? "on" : ""}" data-set="${key}" aria-pressed="${on}"></button>`;
  const ui = S.account || {};
  $app.innerHTML = `<div class="topbar"><button class="nav-btn" data-a="back" aria-label="Back">‹</button><h1>Settings</h1></div>
  <div class="page">
    <div class="chips-bar">${["General", "Account", "Guide", "Adult", "Playback", "Sports", "Community", "App"].map((s) => `<button class="chip" data-jump="${s.toLowerCase()}">${s}</button>`).join("")}</div>
    <div class="section-label" id="s-general">General</div><div class="card">
      <div class="set-row"><div class="grow"><div class="t">Sports</div><div class="h">Teams, live scores and pinned scores.</div></div>${sw(S.sportsOn, "sports")}</div>
      <div class="set-row"><div class="grow"><div class="t">Internet speed test</div><div class="h" id="speed">Checks how fast your connection is right now.</div></div><button class="btn small-btn" data-set="speed">Run</button></div></div>
    <div class="section-label" id="s-account">Account</div><div class="card">
      <div class="kv"><div class="k">Username</div><div>${esc(ui.username || S.creds?.u)}</div></div>
      <div class="kv"><div class="k">Status</div><div>${esc(ui.status || "")}</div></div>
      <div class="kv"><div class="k">Connections</div><div>${ui.active_cons != null ? `${esc(ui.active_cons)} of ${esc(ui.max_connections || "?")} in use` : esc(ui.max_connections || "")}</div></div>
      <img class="banner" src="order_now.png" alt="Order now: renew your subscription" data-set="order" style="margin:.7rem 0">
      <button class="btn small-btn" data-set="signout">Sign out</button></div>
    <div class="section-label" id="s-guide">Guide</div><div class="card">
      <div class="t" style="font-weight:600">Size</div>
      <div class="choices">${[["normal", "Normal"], ["large", "Large"], ["xl", "Extra large"]].map(([k, n]) => `<button class="chip ${S.size === k ? "on" : ""}" data-size="${k}">${n}</button>`).join("")}</div>
      <div class="h small dim">Everything gets bigger: words, buttons, ‹ Back, ☰ and the guide's rows.</div></div>
    <div class="section-label" id="s-adult">Adult content</div><div class="card">
      <div class="set-row"><div class="grow"><div class="t">Adult groups</div><div class="h">${S.adultPin ? "Shown with 🔒. Opening one asks for your PIN." : "Hidden. Set a PIN to show them, locked."}</div></div>
      <button class="btn small-btn" data-set="pin">${S.adultPin ? "Remove PIN" : "Set a PIN"}</button></div></div>
    <div class="section-label" id="s-playback">Playback</div><div class="card">
      <div class="h small dim" style="padding:.3rem 0">Channels play in the best quality your connection allows. If a channel stalls, use Ch + / Ch − or Last; on a slow connection try the speed test above.</div>
      <div class="kv"><div class="k">Keys</div><div class="small">↑ ↓ change channel · Backspace last channel · G guide · M multiview · F full screen · Esc back</div></div></div>
    <div class="section-label" id="s-sports">Sports</div><div class="card">
      <div class="set-row"><div class="grow"><div class="t">Your teams</div><div class="h">${S.teams.length ? esc(S.teams.map((t) => t.name).join(", ")) : "None yet"}</div></div><button class="btn small-btn" data-set="teams">Edit</button></div></div>
    <div class="section-label" id="s-community">Community</div><div class="card">
      <img class="banner" src="discord_join.png" alt="Join us on Discord" data-set="discord">
      <div class="small dim" style="margin-top:.5rem">News, help and channel updates from the Envision community.</div></div>
    <div class="section-label" id="s-app">App</div><div class="card">
      <div class="kv"><div class="k">Version</div><div>Envision web ${esc(CFG.VERSION || "")}</div></div>
      <div class="small dim">Install it: in Chrome or Edge use “Install app”; on iPhone use Share → Add to Home Screen.</div></div>
  </div>`;
  $app.onclick = async (e) => {
    if (e.target.closest("[data-a=back]")) return back();
    const j = e.target.closest("[data-jump]");
    if (j) return document.getElementById("s-" + j.dataset.jump)?.scrollIntoView({ behavior: "smooth" });
    const sz = e.target.closest("[data-size]");
    if (sz) { S.size = sz.dataset.size; ls.set("size", S.size); applySize(); return renderSettings("guide"); }
    const k = e.target.closest("[data-set]")?.dataset.set;
    if (k === "sports") { S.sportsOn = !S.sportsOn; ls.set("sportsOn", S.sportsOn); if (!S.sportsOn) pinned.stop(); return renderSettings(); }
    if (k === "order") return window.open(CFG.RENEW_URL, "_blank", "noopener");
    if (k === "discord") return window.open(CFG.DISCORD_URL, "_blank", "noopener");
    if (k === "teams") return push({ type: "sports", tab: "teams" });
    if (k === "signout") return dialog(`<h3>Sign out?</h3><div class="dim">Favourites stay on this device.</div>`, [["Cancel", null], ["Sign out", () => { ls.del("creds"); S.creds = null; S.account = null; S.stack = []; pinned.stop(); render(); }, true]]);
    if (k === "pin") {
      if (S.adultPin) return askPin(() => { S.adultPin = ""; S.adultOpen = false; ls.set("adultPin", ""); renderSettings(); });
      return pinDialog("Choose a 4-digit PIN", (pin) => { S.adultPin = pin; ls.set("adultPin", pin); renderSettings(); });
    }
    if (k === "speed") return speedTest();
  };
  if (section) setTimeout(() => document.getElementById("s-" + section)?.scrollIntoView(), 30);
}
async function speedTest() {
  const out = document.getElementById("speed");
  out.textContent = "Testing…";
  try {
    const bytes = 20e6, t0 = performance.now();
    const r = await fetch(`https://speed.cloudflare.com/__down?bytes=${bytes}`, { cache: "no-store" });
    const reader = r.body.getReader();
    let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.length; out.textContent = `Testing… ${Math.round(got * 8 / ((performance.now() - t0) / 1000) / 1e6)} Mbps`; }
    const mbps = got * 8 / ((performance.now() - t0) / 1000) / 1e6;
    out.textContent = `${Math.round(mbps)} Mbps · ${mbps >= 25 ? "great, enough for 4K" : mbps >= 10 ? "good for HD" : mbps >= 5 ? "OK for SD; HD may stall" : "slow; channels may stall"}`;
  } catch { out.textContent = "Couldn't run the test. Check your connection."; }
}

// ------------------------------------------------------------------ dialogs
function dialog(html, buttons) {
  const d = document.createElement("div");
  d.className = "dim-back center";
  d.innerHTML = `<div class="dialog">${html}<div class="btns">${buttons.map(([t, , primary], i) => `<button class="btn ${primary ? "primary" : ""}" data-b="${i}">${esc(t)}</button>`).join("")}</div></div>`;
  document.body.appendChild(d);
  d.onclick = (e) => {
    const b = e.target.closest("[data-b]");
    if (e.target === d || b) { d.remove(); if (b) buttons[+b.dataset.b][1]?.(); }
  };
  return d;
}
function sheet(html, onPick) {
  const d = document.createElement("div");
  d.className = "dim-back";
  d.innerHTML = `<div class="sheet"><div class="grab"></div>${html}</div>`;
  document.body.appendChild(d);
  const close = () => d.remove();
  d.onclick = (e) => {
    if (e.target === d) return close();
    const s = e.target.closest("[data-s]");
    if (s) onPick(s.dataset.s, close);
  };
  return d;
}
function pinDialog(title, done) {
  const d = dialog(`<h3>${esc(title)}</h3><input class="pin-input" id="pin" inputmode="numeric" maxlength="4" autocomplete="off">`, [["Cancel", null]]);
  const i = d.querySelector("#pin");
  i.focus();
  i.oninput = () => { i.value = i.value.replace(/\D/g, ""); if (i.value.length === 4) { const v = i.value; d.remove(); done(v); } };
}
function askPin(onOk) {
  if (!S.adultPin) return toast("Set a PIN in Settings → Adult content first");
  pinDialog("Enter your PIN", (pin) => {
    if (pin !== S.adultPin) return toast("Wrong PIN");
    S.adultOpen = true;
    S.all = null; allPromise = null;
    onOk();
  });
}

// ------------------------------------------------------------------ sports (ESPN's public scoreboards)
const LEAGUES = [
  ["nfl", "NFL", "football/nfl", "🏈"], ["nba", "NBA", "basketball/nba", "🏀"], ["nhl", "NHL", "hockey/nhl", "🏒"],
  ["mlb", "MLB", "baseball/mlb", "⚾"], ["cfb", "College Football", "football/college-football", "🏈"],
  ["cbb", "College Basketball", "basketball/mens-college-basketball", "🏀"], ["wnba", "WNBA", "basketball/wnba", "🏀"],
  ["mls", "MLS", "soccer/usa.1", "⚽"], ["epl", "Premier League", "soccer/eng.1", "⚽"], ["ucl", "Champions League", "soccer/uefa.champions", "⚽"],
];
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
async function espn(path) {
  const url = ESPN + path;
  try { const r = await fetch(url); if (r.ok) return r.json(); } catch { /* falls back to the relay */ }
  const r = await fetch(`${RELAY}/espn?u=${encodeURIComponent(url)}`);
  if (!r.ok) throw new Error("Scores aren't available right now.");
  return r.json();
}
function parseGame(ev, lg) {
  const comp = ev.competitions?.[0] || {};
  const side = (h) => {
    const t = comp.competitors?.find((c) => c.homeAway === h) || {};
    return { id: t.team?.id, name: t.team?.shortDisplayName || t.team?.displayName || "", full: t.team?.displayName || "", abbr: t.team?.abbreviation || "", logo: t.team?.logo || "", score: t.score ?? "", rec: t.records?.[0]?.summary || "", winner: t.winner };
  };
  const st = comp.status?.type || ev.status?.type || {};
  return {
    id: ev.id, lg: lg[0], lgName: lg[1], state: st.state, detail: st.shortDetail || st.detail || "",
    start: Date.parse(ev.date), away: side("away"), home: side("home"),
    tv: (comp.broadcasts || []).flatMap((b) => b.names || []).join(", "),
  };
}
const scores = { at: 0, games: [] };
async function loadScores(force) {
  if (!force && now() - scores.at < 30e3) return scores.games;
  const out = await Promise.all(LEAGUES.map((lg) => espn(lg[2] + "/scoreboard").then((d) => (d.events || []).map((e) => parseGame(e, lg))).catch(() => [])));
  scores.games = out.flat();
  scores.at = now();
  return scores.games;
}
// Every channel in the guide that names the game (both teams first, then either team's channel).
async function feedsFor(g) {
  const all = await allChannels();
  const words = (t) => [t.full, t.name].filter((x) => x && x.length > 2).map((x) => x.toLowerCase());
  const a = words(g.away), h = words(g.home);
  const has = (s, ws) => ws.some((w) => s.includes(w));
  const both = [], one = [];
  for (const c of all) {
    const n = c.name.toLowerCase();
    const inA = has(n, a), inH = has(n, h);
    if (inA && inH) both.push(c); else if (inA || inH) one.push(c);
    if (both.length + one.length > 40) break;
  }
  return [...both, ...one];
}
async function watchGame(g) {
  toast("Finding a channel…");
  const f = await feedsFor(g).catch(() => []);
  if (!f.length) return gameFeeds(g, f);
  play(f[0], f);
}
function gameFeeds(g, feeds) {
  sheet(`<h3>${esc(g.away.name)} at ${esc(g.home.name)}</h3>
    <div class="dim small" style="margin-bottom:.6rem">${feeds.length ? `Showing on ${feeds.length} channel${feeds.length === 1 ? "" : "s"}. Pick another if one is down.` : "No channel in your guide names this game right now."}${g.tv ? ` On TV: ${esc(g.tv)}.` : ""}</div>
    <div class="list">${feeds.map((c, i) => `<div class="row" data-s="${i}">${logoBox(c.logo, c.name)}<div class="grow"><div class="title">${esc(c.name)}</div></div><span style="color:var(--accent)">▶</span></div>`).join("")}</div>
    <button class="btn" data-s="search" style="width:100%;margin-top:.7rem">🔍 Search the guide for it</button>`,
  (k, close) => {
    close();
    if (k === "search") { push({ type: "search" }); setTimeout(() => { const q = document.getElementById("q"); if (q) { q.value = g.home.name; q.oninput(); } }, 50); return; }
    play(feeds[+k], feeds);
  });
}
function gameCard(g, i) {
  const live = g.state === "in";
  const team = (t, other) => `<div class="tm ${g.state === "post" && +t.score < +other.score ? "lose" : ""}">${t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy">` : ""}<div class="n">${esc(t.name)}${S.teams.some((x) => x.id === t.id && x.lg === g.lg) ? " ★" : ""}<div class="rec">${esc(t.rec)}</div></div><div class="sc">${g.state === "pre" ? "" : esc(t.score)}</div></div>`;
  return `<div class="game ${live ? "live" : ""}" data-game="${i}">
    <div class="hd"><span>${esc(g.lgName.toUpperCase())}</span><span class="${live ? "st" : ""}">${live ? '<span class="pill">LIVE</span>' : ""}${g.state === "pre" ? fmtTime(g.start) : esc(g.detail)}</span></div>
    ${team(g.away, g.home)}${team(g.home, g.away)}
    ${g.tv ? `<div class="ft">📺 ${esc(g.tv)}</div>` : ""}
    <div class="game-btns"><button class="btn primary" data-gk="watch:${i}">▶ Watch</button>${live ? `<button class="btn" data-gk="pin:${i}">${S.pinned?.id === g.id ? "Unpin" : "📌 Pin score"}</button>` : `<button class="btn" data-gk="feeds:${i}">Channels</button>`}</div></div>`;
}
async function renderSports(top) {
  const tab = top.tab || "now";
  $app.innerHTML = `<div class="topbar"><button class="nav-btn" data-a="back" aria-label="Back">‹</button><h1>Sports<div class="sub" id="upd"></div></h1>
    <button class="icon-btn" data-a="search" aria-label="Search">🔍</button></div>
    <div class="page"><div class="chips-bar">
      <button class="chip ${tab === "now" ? "on" : ""}" data-tab="now">▶ Playing now<span class="live-dot"></span></button>
      <button class="chip ${tab === "mine" ? "on" : ""}" data-tab="mine">★ Your teams</button>
      <button class="chip ${tab === "all" ? "on" : ""}" data-tab="all">All games</button>
      <button class="chip ${tab === "teams" ? "on" : ""}" data-tab="teams">✎ Edit teams</button></div>
    <div id="sp"><div class="empty">Loading scores…</div></div><div class="small dim" style="margin-top:1rem">Hold or right-click a game for every channel showing it.</div></div>`;
  $app.onclick = async (e) => {
    if (e.target.closest("[data-a=back]")) return back();
    if (e.target.closest("[data-a=search]")) return push({ type: "search" });
    const t = e.target.closest("[data-tab]");
    if (t) { top.tab = t.dataset.tab; return renderSports(top); }
    const gk = e.target.closest("[data-gk]");
    if (gk) {
      const [k, i] = gk.dataset.gk.split(":"); const g = sportsView[+i];
      if (k === "watch") return watchGame(g);
      if (k === "feeds") return gameFeeds(g, await feedsFor(g).catch(() => []));
      if (k === "pin") { pinned.toggle(g); return renderSports(top); }
    }
    const card = e.target.closest("[data-game]");
    if (card) return watchGame(sportsView[+card.dataset.game]);
    const tm = e.target.closest("[data-team]");
    if (tm) return teamPicker.toggle(tm);
    const lgc = e.target.closest("[data-lg]");
    if (lgc) { teamPicker.lg = lgc.dataset.lg; return teamPicker.draw(); }
  };
  if (tab === "teams") return teamPicker.draw();
  let games;
  try { games = await loadScores(); } catch (e) { document.getElementById("sp").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.stack[S.stack.length - 1] !== top) return;
  document.getElementById("upd").textContent = `Updated ${fmtTime(scores.at)}`;
  const mine = (g) => S.teams.some((t) => t.lg === g.lg && (t.id === g.home.id || t.id === g.away.id));
  let list = tab === "now" ? games.filter((g) => g.state === "in") : tab === "mine" ? games.filter(mine) : games;
  list = [...list].sort((a, b) => (b.state === "in") - (a.state === "in") || mine(b) - mine(a) || a.start - b.start);
  sportsView = list;
  document.getElementById("sp").innerHTML = list.length ? `<div class="games">${list.map(gameCard).join("")}</div>`
    : `<div class="empty">${tab === "now" ? "No games are on right now." : tab === "mine" ? "No games today for your teams. Pick teams in ✎ Edit teams." : "No games today."}</div>`;
  clearTimeout(renderSports.t);
  renderSports.t = setTimeout(() => { if (S.stack[S.stack.length - 1] === top && top.tab !== "teams") { scores.at = 0; renderSports(top); } }, 45e3);
}
let sportsView = [];
document.addEventListener("contextmenu", async (e) => {
  const card = e.target.closest("[data-game]");
  if (!card) return;
  e.preventDefault();
  const g = sportsView[+card.dataset.game];
  gameFeeds(g, await feedsFor(g).catch(() => []));
});
// Touch: hold a game or channel for its options. Android sends its own "contextmenu" on a long
// press; iPhones don't, so this sends one when nothing else did.
let holdT = 0, lastCtx = 0;
document.addEventListener("contextmenu", () => { lastCtx = now(); }, true);
document.addEventListener("touchstart", (e) => {
  const card = e.target.closest("[data-game],[data-i]");
  if (!card) return;
  holdT = setTimeout(() => {
    holdT = -1;
    if (now() - lastCtx > 800) card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  }, 650);
}, { passive: true });
document.addEventListener("touchmove", () => clearTimeout(holdT), { passive: true });
document.addEventListener("touchend", (e) => { clearTimeout(holdT); if (holdT === -1) { e.preventDefault(); holdT = 0; } });

const teamPicker = {
  lg: "nfl",
  cache: {},
  async draw() {
    const sp = document.getElementById("sp");
    if (!sp) return;
    const lg = LEAGUES.find((l) => l[0] === teamPicker.lg);
    sp.innerHTML = `<div class="chips-bar">${LEAGUES.map((l) => `<button class="chip ${l[0] === lg[0] ? "on" : ""}" data-lg="${l[0]}">${l[3]} ${esc(l[1])}${S.teams.some((t) => t.lg === l[0]) ? ` (${S.teams.filter((t) => t.lg === l[0]).length})` : ""}</button>`).join("")}</div><div id="tg"><div class="empty">Loading teams…</div></div>`;
    let teams = teamPicker.cache[lg[0]];
    if (!teams) {
      try {
        const d = await espn(lg[2] + "/teams?limit=400");
        teams = (d.sports?.[0]?.leagues?.[0]?.teams || []).map((x) => x.team).map((t) => ({ lg: lg[0], id: t.id, name: t.shortDisplayName || t.displayName, logo: t.logos?.[0]?.href || "" }))
          .sort((a, b) => a.name.localeCompare(b.name));
        teamPicker.cache[lg[0]] = teams;
      } catch (e) { document.getElementById("tg").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    }
    teamPicker.teams = teams;
    const tg = document.getElementById("tg");
    if (!tg) return;
    tg.innerHTML = `<div class="team-grid">${teams.map((t, i) => {
      const on = S.teams.some((x) => x.lg === t.lg && x.id === t.id);
      return `<div class="team ${on ? "on" : ""}" data-team="${i}">${t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy">` : ""}${on ? "✓ " : ""}${esc(t.name)}</div>`;
    }).join("")}</div>`;
  },
  toggle(el) {
    const t = teamPicker.teams[+el.dataset.team];
    const on = S.teams.some((x) => x.lg === t.lg && x.id === t.id);
    S.teams = on ? S.teams.filter((x) => !(x.lg === t.lg && x.id === t.id)) : [...S.teams, t];
    ls.set("teams", S.teams);
    teamPicker.draw();
  },
};

// A live score pinned on screen (tap it for Watch, Unpin or Hide).
const pinned = {
  timer: 0,
  game: null,
  hidden: false,
  toggle(g) {
    if (S.pinned?.id === g.id) { pinned.stop(); toast("Score unpinned"); return; }
    S.pinned = { id: g.id, lg: g.lg };
    ls.set("pinned", S.pinned);
    pinned.game = g;
    pinned.hidden = false;
    pinned.start();
    toast("Score pinned · tap it for options");
  },
  start() {
    clearInterval(pinned.timer);
    const tick = async () => {
      if (!S.pinned || !S.sportsOn) return;
      const g = (await loadScores(true).catch(() => [])).find((x) => x.id === S.pinned.id);
      if (!g || g.state === "post") { if (g) toast(`Final: ${g.away.abbr} ${g.away.score} – ${g.home.score} ${g.home.abbr}`); return pinned.stop(); }
      pinned.game = g;
      pinned.draw();
    };
    tick();
    pinned.timer = setInterval(tick, 30e3);
  },
  stop() {
    clearInterval(pinned.timer);
    S.pinned = null; pinned.game = null;
    ls.set("pinned", null);
    document.querySelector(".pinned")?.remove();
  },
  draw() {
    document.querySelector(".pinned")?.remove();
    const g = pinned.game;
    if (!g || pinned.hidden || !S.sportsOn) return;
    const el = document.createElement("div");
    el.className = "pinned";
    el.innerHTML = `<span class="live-dot" style="margin:0"></span>${g.away.logo ? `<img src="${esc(g.away.logo)}" alt="">` : ""}${esc(g.away.abbr)} ${esc(g.away.score)} – ${esc(g.home.score)} ${esc(g.home.abbr)}${g.home.logo ? `<img src="${esc(g.home.logo)}" alt="">` : ""}<span class="clk">${esc(g.detail)}</span>`;
    el.onclick = () => dialog(`<h3>${esc(g.away.name)} at ${esc(g.home.name)}</h3><div class="dim">${esc(g.detail)}</div>`,
      [["Hide", () => { pinned.hidden = true; el.remove(); }], ["Unpin", () => pinned.stop()], ["▶ Watch", () => watchGame(g), true]]);
    (player.el || document.body).appendChild(el);
  },
};

// ------------------------------------------------------------------ start
(async function start() {
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
  if (!S.creds) return renderLogin();
  $app.innerHTML = `<div class="login"><img class="logo" src="logo_square.png" alt="Envision"><div class="spinner" style="position:static;margin:1rem auto;width:2.4rem;height:2.4rem;border:.25rem solid var(--accent-dim);border-top-color:var(--accent);border-radius:50%;animation:spin .9s linear infinite"></div></div>`;
  try { await signIn(); } catch (e) { renderLogin(e.message); }
})();
