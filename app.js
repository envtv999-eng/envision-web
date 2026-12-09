/* Envision web app. One file, no framework: light and fast.
 *
 * Screens: Sign in → groups (upright) or the guide (sideways / wide screens) → channels → player.
 * Also Search, Sports (live games in the sports you pick, every channel showing a game, Sports mode) and Settings.
 * The Xtream server and its streams are reached through the relay (config.js → RELAY).
 */
"use strict";

const CFG = window.ENVISION || {};
const RELAY = (CFG.RELAY || "").replace(/\/$/, "");
const $app = document.getElementById("app");

// ------------------------------------------------------------------ small helpers
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Saved values: ls stays on the device, ss lasts until the browser or app is closed.
const store = (area) => ({
  get(k, d) { try { const v = window[area].getItem("env." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { window[area].setItem("env." + k, JSON.stringify(v)); } catch { /* full or private */ } },
  del(k) { try { window[area].removeItem("env." + k); } catch { /* ignore */ } },
});
const ls = store("localStorage"), ss = store("sessionStorage");
// The login: kept on this device ("Stay signed in"), or only until the browser or app is closed.
const login = {
  get: () => ls.get("creds", null) || ss.get("creds", null),
  save(c, stay) {
    ls.set("stayIn", stay);
    login.clear();
    (stay ? ls : ss).set("creds", c);
  },
  clear() { ls.del("creds"); ss.del("creds"); },
};
const now = () => Date.now();
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
// When a game starts: "7:05 PM" today, "Tomorrow 7:05 PM", "Sat Dec 5 · 1:00 PM" later on. Games with
// no start time yet (ESPN "TBD") show their date and "Time TBD".
function whenText(g) {
  const u = new Date(g.start);
  const date = dayLabel(g.tbd ? new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), 12) : u); // TBD: only the day is known
  const time = g.tbd ? "Time TBD" : fmtTime(g.start);
  return date ? `${date} · ${time}` : time;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), msg.length > 40 ? 4500 : 2600);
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
const pct = (p) => (p ? Math.min(100, (now() - p.start) / (p.end - p.start) * 100) : 0);
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
// The first of each: drops repeats (same key) from lists the score service sends. No key: always kept.
const uniqBy = (list, key) => { const seen = new Set(); return (list || []).filter((x) => { const k = key(x); return k == null || (!seen.has(k) && seen.add(k)); }); };
// Runs fn(el) once for each element as it nears the screen (rows and cards load their extras lazily).
function whenSeen(els, fn, opts) {
  const io = new IntersectionObserver((entries) => entries.forEach((en) => { if (en.isIntersecting) { io.unobserve(en.target); fn(en.target); } }), opts);
  els.forEach((el) => io.observe(el));
}
const NOW_TAG = '<span class="now-tag">NOW</span>';
const SLOT = 30 * 60e3, SLOTS = 24; // the guide: half-hour columns, 12 hours
// "" today, "Tomorrow", or "Sat, Dec 5".
function dayLabel(ms) {
  const day = (x) => new Date(x).toDateString();
  return day(ms) === day(now()) ? "" : day(ms) === day(now() + 864e5) ? "Tomorrow" : new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}
// Focus something in a sheet or dialog once it's drawn, when the remote or keyboard is in use.
const focusSoon = (root, sel) => setTimeout(() => usingKeys && root.querySelector(sel)?.focus(), 0);
// Redraw part of a sheet without losing the scroll position, then put the focus back on what was picked.
function keepPlace(d, k, redraw) {
  const sh = d.querySelector(".sheet"), top = sh.scrollTop;
  return Promise.resolve(redraw()).then(() => { sh.scrollTop = top; d.querySelector(`[data-s="${k}"]`)?.focus({ preventScroll: true }); });
}
// A row of choice chips: [[value, label], …], the current value, and the attribute each chip carries.
const chipRow = (list, cur, attr) => `<div class="choices">${list.map(([k, n]) => `<button class="chip ${cur === k ? "on" : ""}" ${attr(k)}>${n}</button>`).join("")}</div>`;
function logoBox(url, name) {
  const txt = esc((name || "").replace(/^[A-Z]{2,4}\s*[|:]\s*/, "").slice(0, 10));
  return `<div class="logo-box">${url ? `<img loading="lazy" src="${esc(url)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'txt',textContent:'${txt.replace(/'/g, "")}'}))">` : `<div class="txt">${txt}</div>`}</div>`;
}

// ------------------------------------------------------------------ state
// Settings and lists saved on this device (also re-read by "Restart initial setup").
const savedPrefs = () => ({
  favs: ls.get("favs", []),             // channel objects
  hidden: ls.get("hiddenGroups", []),   // group ids the user hid
  recents: ls.get("recents", []),
  size: ls.get("size", 100),            // text size, %
  sportsOn: ls.get("sportsOn", true),   // Sports mode: live games first, sports above the groups, pinnable scores
  adultPin: ls.get("adultPin", ""),
  leagues: ls.get("leagues", null),     // null: every sport
  buffer: ls.get("buffer", "normal"),
  start: ls.get("start", null),         // start screen: guide · sports · favs · last (unset: Sports when Sports mode is on)
  saver: ls.get("saver", "off"),        // data saver: off · on · mobile
  myTeams: ls.get("myTeams", []),       // followed teams: { key: "lg:id", lg, id, name, abbr, logo }
  groupOrder: ls.get("groupOrder", []), // group ids in the order the user arranged
  pinned: ls.get("pinned", null),
  lastGroup: ls.get("lastGroup", null),
});
const S = {
  creds: login.get(),
  account: null,
  cats: [],
  byCat: new Map(),         // category id → channels
  all: null,                // every channel (loaded when needed)
  adultOpen: false,
  ...savedPrefs(),
  stack: [],                // screens open over the home screen
  playing: null, previous: null, second: null,
};
// Values saved by older versions: named text sizes, and the "auto" start screen.
if (typeof S.size === "string") { S.size = { normal: 100, large: 120, xl: 125 }[S.size] || 100; ls.set("size", S.size); }
if (S.start === "auto") { S.start = null; ls.del("start"); }
// Change a setting and save it.
function setPref(key, v, store = key) { S[key] = v; ls.set(store, v); }
// Switch an on/off setting kept only on the device; returns the new value.
const flip = (key, dflt) => { const v = !ls.get(key, dflt); ls.set(key, v); return v; };
const topScreen = () => S.stack[S.stack.length - 1];
const topModal = () => [...document.querySelectorAll(".dim-back")].pop();
const FAV = "fav", REC = "rec", SPORTS = "sports";
const ADULT = /\b(adult|xxx|18\+|porn|for adults)\b/i;
const isAdultCat = (c) => ADULT.test(c?.category_name || "");

const catName = (id) => (id === FAV ? "Favourites" : id === REC ? "Recents" : S.cats.find((c) => c.category_id === id)?.category_name || "");
// Open a group: adult groups ask for the PIN first. Remembered as the last group.
function openCat(id, then) {
  const cat = S.cats.find((c) => c.category_id === id);
  const go = () => { S.lastGroup = id; ls.set("lastGroup", id); then(); };
  return cat && isAdultCat(cat) && !S.adultOpen ? askPin(go) : go();
}

// Text size: 80–135 %. Everything sized in rem follows (lists, guide, player, settings, buttons);
// the Order now and Discord pictures are sized in px, so they stay the same.
const SIZE_MIN = 80, SIZE_MAX = 135;
// A− 100% A+ (attr: the data attribute the buttons use; cls: extra button class).
const sizeStepper = (attr, cls = "") => `<div class="stepper"><button class="btn ${cls}" ${attr}="-5" aria-label="Smaller" ${S.size <= SIZE_MIN ? "disabled" : ""}>A−</button><b>${S.size}%</b><button class="btn ${cls}" ${attr}="5" aria-label="Bigger" ${S.size >= SIZE_MAX ? "disabled" : ""}>A+</button></div>`;
function applySize() {
  S.size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(+S.size / 5) * 5 || 100));
  document.documentElement.style.fontSize = (16 * S.size / 100) + "px";
}
applySize();
const setSize = (v) => { S.size = v; applySize(); ls.set("size", S.size); };

// ------------------------------------------------------------------ Xtream API (through the relay)
async function api(action, params = {}) {
  if (!RELAY) throw new Error("The relay address isn't set in config.js yet.");
  const q = new URLSearchParams({ username: S.creds.u, password: S.creds.p, ...(action ? { action } : {}), ...params });
  const r = await fetch(`${RELAY}/api?${q}`);
  if (r.status === 401 || r.status === 403) throw new Error("The server refused the sign-in. Check your username and password.");
  if (!r.ok) throw new Error(`Server error (${r.status}).`);
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error("Unexpected answer from the server."); }
}
const chan = (s) => ({ id: +s.stream_id, name: s.name || "", logo: s.stream_icon || "", cat: String(s.category_id ?? "") });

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
function streamUrl(id) {
  const u = new URL(CFG.SERVER);
  const direct = `${u.origin}/live/${encodeURIComponent(S.creds.u)}/${encodeURIComponent(S.creds.p)}/${id}.m3u8`;
  return `${RELAY}/s?u=${encodeURIComponent(direct)}`;
}

// ------------------------------------------------------------------ guide data (a day per channel, cached 30 min)
const EPG = new Map();
const epgQueue = [];
let epgBusy = 0;
// When a channel has no guide data, its name stands in (PPV and league channels put the event in the name).
const bareName = (c) => (c.name.replace(/^\s*[^|]{1,8}\|\s*/, "").trim() || c.name);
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
const openSports = () => push({ type: "sports", tab: "all" }); // Sports opens on All games
function back() { if (S.stack.length) history.back(); }
window.addEventListener("popstate", (e) => {
  if (skipPop) {
    skipPop--;
    // Keep stepping over leftover sheet steps; stop at a real one (and catch up if it's a screen back).
    if (e.state?.sheet && !openSheet()) { skipPop++; history.back(); return; }
    if ((e.state?.depth || 0) >= S.stack.length) return;
  }
  const top = topModal();
  if (top?._popped === false) {
    top._popped = true; top.remove(); top.dispatchEvent(new Event("dismiss"));
    if (e.state?.sheet && !openSheet()) { skipPop++; history.back(); }
    return;
  }
  if (player.picking) return player.endPick();
  const depth = e.state?.depth || 0;
  const fromLive = S.stack.length === depth + 1 && S.stack[depth].type === "search" && S.stack[depth].live;
  while (S.stack.length > depth) if (S.stack.pop().type === "player") stopPlayer();
  if (fromLive && !player.el) setTimeout(resumeLive, 50);
  // Back on the guide (nothing open over it): show the groups. Back again leaves the app.
  if (depth === 0 && e.state?.root) {
    if (guide.forced && !home.guideMode()) { guide.forced = false; history.pushState({ depth: 0 }, ""); }
    else if (home.guideMode() && !home.drawer) { home.drawer = true; history.pushState({ depth: 0 }, ""); }
  }
  render();
  // Landed on a leftover sheet step (that sheet closed a different way): step over it.
  if (e.state?.sheet && !openSheet()) { skipPop++; history.back(); }
});
history.replaceState({ depth: 0, root: true }, "");
history.pushState({ depth: 0 }, "");

// ------------------------------------------------------------------ rendering
function render() {
  setTimeout(() => { focusFirst(); guidePreview.update(); }, 0);
  if (!S.creds || !S.account) return renderLogin();
  const top = topScreen();
  if (top?.type === "player") return; // the player draws itself over everything
  $app.innerHTML = "";
  if (!top) return home.render();
  if (top.type === "channels") return renderChannels(top.cat);
  if (top.type === "search") return renderSearch();
  if (top.type === "settings") return renderSettings(top.section);
  if (top.type === "sports") return renderSports(top);
}
// Turning the phone: sideways shows the guide, upright shows the lists. A group's channel list
// turns into that group's guide, and back into the list when the phone is upright again.
function onRotate() {
  const mode = home.guideMode();
  if (mode === home.lastMode || !S.account) return;
  home.lastMode = mode;
  guide.forced = false;
  const top = topScreen();
  if (mode && top?.type === "channels" && S.stack.length === 1) {
    guide.cat = top.cat; home.fromList = top.cat;
    return back(); // popstate draws the guide
  }
  if (!mode && !S.stack.length && home.fromList && guide.cat) {
    home.fromList = null;
    return push({ type: "channels", cat: guide.cat });
  }
  home.fromList = null;
  if (!S.stack.length) render();
}
// Browsers report the new size at different moments after a turn, so check again shortly after.
// (The guide's live preview is re-measured too: a window resized without turning, or full screen on or off.)
const rotateSoon = () => { const go = () => { onRotate(); guidePreview.update(); }; go(); setTimeout(go, 250); setTimeout(go, 700); };
window.addEventListener("resize", rotateSoon);
window.addEventListener("orientationchange", rotateSoon);
screen.orientation?.addEventListener?.("change", rotateSoon);

// ------------------------------------------------------------------ sign in
// First launch on this device (never signed in): ask first whether they have an account.
// "I need an account" opens the store (the same link as Settings → Order); "I have an account" signs in.
function renderWelcome() {
  $app.innerHTML = `
  <div class="login welcome">
    <img class="logo" src="logo_square.png" alt="Envision">
    <h2>Welcome to Envision</h2>
    <div class="dim">Live TV, sports and a full guide on your phone, tablet or computer.</div>
    <button class="btn primary" id="have">I have an account</button>
    <button class="btn" id="need">I need an account</button>
    <div class="small dim stay-hint">Opens our store. Come back and tap "I have an account" once you have your username and password.</div>
  </div>`;
  document.getElementById("have").onclick = () => { ss.set("welcomed", true); renderLogin(); };
  document.getElementById("need").onclick = () => window.open(CFG.RENEW_URL, "_blank", "noopener");
  focusSoon($app, "#have");
}

function renderLogin(error = "") {
  if (!error && !S.creds?.u && !ls.get("setup2", false) && !ss.get("welcomed", false)) return renderWelcome();
  const back = !S.creds?.u && !ls.get("setup2", false); // came from the welcome screen
  $app.innerHTML = `
  <div class="login">
    <img class="logo" src="logo_square.png" alt="Envision">
    <h2>Sign in</h2>
    <div class="dim">Use the username and password from your provider.</div>
    <label class="field">👤<input id="u" autocomplete="username" placeholder="Username" value="${esc(S.creds?.u || "")}"></label>
    <label class="field">🔑<input id="p" type="password" autocomplete="current-password" placeholder="Password"><button class="icon-btn" id="eye" type="button" aria-label="Show password">👁</button></label>
    ${error ? `<div class="error">${esc(error)}</div>` : ""}
    <label class="stay"><input type="checkbox" id="stay" ${ls.get("stayIn", true) ? "checked" : ""}> Stay signed in on this device</label>
    <div class="small dim stay-hint">Untick on a shared TV or computer: you'll be signed out when the browser or app is closed.</div>
    <button class="btn primary" id="go">Sign in</button>
    <img class="banner" src="order_now.png" alt="Order now" id="order" style="max-width:360px;margin-top:1rem">
    ${back ? `<button class="btn link" id="wback">‹ Back</button>` : ""}
  </div>`;
  document.getElementById("wback")?.addEventListener("click", () => { ss.del("welcomed"); renderWelcome(); });
  const go = async () => {
    const u = document.getElementById("u").value.trim(), p = document.getElementById("p").value;
    if (!u || !p) return;
    const btn = document.getElementById("go");
    btn.disabled = true; btn.textContent = "Signing in…";
    S.creds = { u, p };
    login.stay = document.getElementById("stay").checked;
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
  presence.start();
  login.save(S.creds, login.stay ?? ls.get("stayIn", true));
  await loadCategories();
  render();
  if (S.pinned) pinned.start();
  if (!ls.get("setup2", false)) { ls.set("seenVersion", CFG.VERSION); firstLaunch(); }
  else {
    openStart();
    rotateHint();
    changelog.afterUpdate();
  }
  loadHls(); // ready before the first channel
}

// ------------------------------------------------------------------ start screen (Settings → General)
const STARTS = [["guide", "Guide"], ["sports", "Sports"], ["favs", "Favourites"], ["last", "Last channel"]];
const startScreen = () => (S.start === "sports" && !S.sportsOn ? "guide" : S.start || (S.sportsOn ? "sports" : "guide"));
function openStart() {
  const st = startScreen();
  if (st === "sports") return openSports();
  if (st === "guide") return; // the home screen: the guide (sideways) or the groups
  if (st === "favs") {
    if (home.guideMode()) { guide.cat = FAV; return render(); }
    return push({ type: "channels", cat: FAV });
  }
  if (st === "last" && S.recents[0]) play(S.recents[0], S.recents);
}

// ------------------------------------------------------------------ first launch: full screen, install, Sports mode
const isTouch = matchMedia("(pointer: coarse)").matches;
const isStandalone = () => matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches || navigator.standalone === true;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let installPrompt = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });

function ask(html, buttons) {
  return new Promise((resolve) => {
    const d = dialog(html, buttons.map(([t, primary], i) => [t, () => resolve(i), primary]));
    d.classList.add("setup");
    onClose(d, () => resolve(-1));
    setTimeout(() => d.querySelector(".btn.primary")?.focus(), 0);
  });
}
// Full screen is the whole page, so the guide, menus and the pinned score can show over the video.
function goFullscreen(toggle) {
  if (document.fullscreenElement) return toggle && document.exitFullscreen().catch(() => {});
  document.documentElement.requestFullscreen?.({ navigationUI: "hide" }).catch(() => {});
}
// Full screen (setup or Settings): hides the phone's status bar and navigation bar. Phones drop full
// screen after a Back gesture or switching apps, and a page may only ask for it on a tap or key,
// so every tap or key while it's off asks again.
const wantFull = () => !!document.documentElement.requestFullscreen && !isIOS && ls.get("fullscreen", false);
// (Not while the mini player floats: asking for full screen then could close it.)
const keepFull = () => { if (wantFull() && !document.fullscreenElement && !player.mini) goFullscreen(); };
addEventListener("pointerup", keepFull, true);
addEventListener("keyup", keepFull, true);
let rotateShown = false;
function rotateHint() {
  if (rotateShown || !isTouch || home.guideMode()) return;
  rotateShown = true;
  setTimeout(() => toast("📱 Turn your phone sideways for the full guide"), 700);
}
async function askInstall() {
  if (isStandalone()) return ask(`<h3>Envision is installed</h3><div class="dim">You're using the installed app on this device.</div>`, [["OK", true]]);
  if (!installPrompt) await sleep(800);
  if (installPrompt) {
    const inst = await ask(`<h3>Install Envision?</h3><div class="dim">Add it to your ${isTouch ? "home screen" : "computer"} so it opens like an app, without the browser bars.</div>`, [["Not now", false], ["Install", true]]);
    if (inst === 1) { installPrompt.prompt(); await installPrompt.userChoice.catch(() => {}); installPrompt = null; }
    return;
  }
  const how = isIOS ? "Tap <b>Share</b> <span style=\"font-size:1.1em\">⬆︎</span>, then <b>Add to Home Screen</b>."
    : isTouch ? "Open the browser menu <b>⋮</b>, then <b>Add to Home screen</b> or <b>Install app</b>."
    : "Use the <b>install icon</b> at the right end of the address bar, or the browser menu → <b>Install Envision</b>.";
  await ask(`<h3>Add Envision to your ${isTouch ? "home screen" : "computer"}?</h3><div class="dim">${how} It then opens like an app.</div>`, [["OK", true]]);
}
// Setup: text size, with the same A− / A+ as Settings and a live preview (the whole app resizes).
function askTextSize() {
  return new Promise((done) => {
    const body = () => `<h3>Text size</h3><div class="dim small" style="margin-bottom:.8rem">Make words and buttons bigger or smaller. You can change it later in Settings → Guide.</div>
      <div class="size-pick">${sizeStepper("data-s")}</div>
      <div class="size-sample">Tonight: Patriots at Chargers · 8:20 PM</div>
      <div class="game-btns sticky-btns" style="margin-top:1rem">${S.size !== 100 ? `<button class="btn" data-s="reset">100%</button>` : ""}<button class="btn primary" data-s="done">Done</button></div>`;
    const d = sheet(body(), (k) => {
      if (k === "done") return finish();
      setSize(k === "reset" ? 100 : S.size + +k);
      keepPlace(d, k, () => refill(d, body()));
    });
    const finish = onClose(d, done);
    focusSoon(d, "[data-s='done']");
  });
}
// keep: what "Restart setup" kept (kept choices that exist skip their step).
async function firstLaunch(keep = {}) {
  // Restart setup: a step is skipped when you kept its choice and there is one saved.
  const kept = {
    size: keep.size && ls.get("size", null) !== null,
    groups: keep.groups && (ls.get("hiddenGroups", null) !== null || S.groupOrder.length > 0),
    sports: keep.sports && ls.get("sportsOn", null) !== null && (!S.sportsOn || S.leagues?.length > 0),
    teams: keep.teams && S.myTeams.length > 0,
  };
  // 1. Text size
  if (!kept.size) await askTextSize();
  // 2. Full screen
  if (document.documentElement.requestFullscreen && !isIOS) {
    const fs = await ask(`<h3>Full screen?</h3><div class="dim">Open Envision in full screen every time this site opens.</div>`, [["No", false], ["Yes, full screen", true]]);
    ls.set("fullscreen", fs === 1);
    if (fs === 1) goFullscreen();
  }
  // 3. Install as an app / add to the home screen
  if (!isStandalone()) await askInstall();
  // 4. Which groups to show
  if (S.cats.length > 1 && !kept.groups) await new Promise((r) => pickGroups(r, true));
  // 5. Sports mode, your sports, then your teams
  const teamsThenSports = () => (kept.teams ? openSports() : pickTeams(openSports, true));
  if (kept.sports) {
    ls.set("setup2", true);
    render();
    if (S.sportsOn) return teamsThenSports();
    return rotateHint();
  }
  const sm = await ask(`<h3>Sports mode?</h3><div class="dim">Opens on live games, keeps scores up to date and the score of the game you're watching on screen. You pick the sports next.</div>`, [["No thanks", false], ["Yes, Sports mode", true]]);
  ls.set("setup2", true);
  if (sm === 1) {
    setPref("sportsOn", true);
    if (!(keep.sports && S.leagues?.length)) setPref("leagues", []); // start with none: pick the ones you want
    scores.at = 0;
    return askSports((skipped) => (skipped ? rotateHint() : teamsThenSports()));
  }
  setPref("sportsOn", false);
  render();
  toast("Sports mode is off. Turn it on any time in Settings → Sports.");
  rotateHint();
}

// Show or hide groups. Hidden groups leave the group list and the guide; search still finds their channels.
function pickGroups(onDone, first) {
  const cats = S.cats.filter((c) => !isAdultCat(c) || S.adultPin);
  const body = () => `<div class="list">${cats.map((c, i) => {
    const on = !S.hidden.includes(c.category_id);
    return `<div class="row ${on ? "" : "off"}" tabindex="0" data-s="g:${i}"><div class="badge">${on ? "✓" : ""}</div><div class="grow"><div class="title">${esc(c.category_name)}</div></div><span class="small ${on ? "accent" : "dim"}">${on ? "Shown" : "Hidden"}</span></div>`;
  }).join("")}</div>`;
  const d = sheet(`<h3>${first ? "Which groups do you want?" : "Groups"}</h3><div class="dim small" style="margin-bottom:.6rem">Tap a group to show or hide it. You can change this later in Settings → Guide.</div>
    <div class="choices" style="margin-bottom:.6rem"><button class="chip" data-s="all">Show all</button><button class="chip" data-s="none">Hide all</button></div>
    <div id="pg">${body()}</div>
    <div class="game-btns sticky-btns"><button class="btn primary" data-s="done">Done</button></div>`,
  (k) => {
    if (k === "done") return finish();
    if (k === "all") S.hidden = [];
    if (k === "none") S.hidden = cats.map((c) => c.category_id);
    if (k.startsWith("g:")) {
      const id = cats[+k.slice(2)].category_id;
      S.hidden = S.hidden.includes(id) ? S.hidden.filter((x) => x !== id) : [...S.hidden, id];
    }
    keepPlace(d, k, () => { d.querySelector("#pg").innerHTML = body(); });
  });
  const finish = onClose(d, () => {
    ls.set("hiddenGroups", S.hidden); // saved even when nothing changed: "keep groups" knows you chose
    if (S.hidden.includes(S.lastGroup)) { S.lastGroup = null; ls.del("lastGroup"); guide.cat = null; }
    render();
    onDone?.();
  });
  focusSoon(d, ".row");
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

// From the player: back to the home screen in one step, then the guide.
function toGuide(cat) {
  const n = S.stack.length;
  n ? history.go(-n) : back();
  setTimeout(() => showGuide(cat), 150);
}
// The guide, also when the phone is upright (then it has a ☷ button back to the lists).
function showGuide(cat) {
  if (cat) guide.cat = cat;
  if (!home.guideMode()) guide.forced = true;
  player.picking ? guide.render() : render(); // picking screen 2: the guide opens over the player
}
// Groups in the order the user arranged (new groups from the provider go at the end).
function orderedCats() {
  const pos = new Map(S.groupOrder.map((id, i) => [id, i]));
  return S.cats.map((c, i) => ({ c, i })).sort((a, b) => (pos.get(a.c.category_id) ?? 1e6 + a.i) - (pos.get(b.c.category_id) ?? 1e6 + b.i)).map((x) => x.c);
}
function groupRows() {
  const rows = [];
  if (S.sportsOn) rows.push({ id: SPORTS, name: "Sports", icon: "🏆" });
  rows.push({ id: FAV, name: "Favourites", icon: "★", meta: plural(S.favs.length, "channel") });
  rows.push({ id: REC, name: "Recents", icon: "🕘", meta: "Channels you watched last" });
  for (const c of orderedCats()) {
    if (isAdultCat(c) && !S.adultPin) continue;
    if (S.hidden.includes(c.category_id)) continue;
    rows.push({ id: c.category_id, name: c.category_name, adult: isAdultCat(c) });
  }
  return rows;
}
function openGroup(id) {
  if (id === SPORTS) return openSports();
  openCat(id, () => push({ type: "channels", cat: id }));
}

function renderGroups() {
  $app.innerHTML = `
  <div class="topbar"><img class="brand" src="header_logo.png" alt="Envision"><h1></h1>
    ${liveBtn()}<button class="icon-btn" data-a="search" aria-label="Search">🔍</button>
    <button class="icon-btn" data-a="settings" aria-label="Settings">⚙</button></div>
  <div class="page">
    <div class="hint-card" data-a="guide"><span style="font-size:1.4rem">📱</span><div class="grow"><b>Turn your phone sideways for the full guide</b><div class="small dim">Or tap here</div></div><span class="chev">›</span></div>
    ${S.sportsOn ? `<div class="sec-head" data-g="${SPORTS}" tabindex="0"><span class="section-label">🏆 Sports</span><span class="small dim" id="gs-sub"></span><span class="grow"></span><span class="accent small">See all ›</span></div>
    <div class="games strip" id="gsports"><div class="game skel"></div><div class="game skel"></div></div>
    ` : ""}
    <div class="sec-head plain"><span class="section-label">Groups</span><span class="grow"></span><button class="chip small-chip" data-a="reorder">⇅ Reorder</button></div>
    <div class="list" id="grows">${groupRows().filter((g) => g.id !== SPORTS).map((g) => `
      <div class="row" data-g="${esc(g.id)}" ${g.icon ? "" : `data-key="${esc(g.id)}"`}>${g.icon ? `<div class="badge">${esc(g.icon)}</div>` : ""}<div class="grow"><div class="title">${esc(g.name)}${g.adult ? " 🔒" : ""}</div>${g.meta ? `<div class="meta">${esc(g.meta)}</div>` : ""}</div><span class="chev">›</span></div>`).join("")}
    </div>
  </div>`;
  $app.onclick = async (e) => {
    if (await onGameClick(e, groupSports)) return;
    if (e.target.closest(".reordering")) return; // arranging: rows don't open
    const g = e.target.closest("[data-g]");
    if (g) return openGroup(g.dataset.g);
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "live") return resumeLive();
    if (a === "search") push({ type: "search" });
    if (a === "settings") push({ type: "settings" });
    if (a === "guide") showGuide();
    if (a === "reorder") reorderGroups();
  };
  pinned.draw();
  if (S.sportsOn) groupSports();
}
// Sports mode: live games (or what's next) on top of the groups, kept up to date.
async function groupSports() {
  const box = document.getElementById("gsports");
  if (!box) return;
  let games = [];
  try { games = await loadScores(); } catch { /* shows "No games" */ }
  if (!document.getElementById("gsports")) return;
  games = shown(games);
  const live = games.filter((g) => g.state === "in");
  // Above the groups: live games, otherwise only what starts in the next 24 hours (the Sports page has the rest).
  const list = sortGames(live.length ? live : games.filter((g) => g.state === "pre" && !g.tbd && g.start < now() + 864e5)).slice(0, 12);
  sportsView = list;
  document.getElementById("gs-sub").textContent = live.length ? `${live.length} live now` : list.length ? "Coming up" : "";
  const focused = document.activeElement?.closest?.("#gsports [data-game]")?.dataset.game;
  box.innerHTML = list.length ? list.map(gameCard).join("") : `<div class="empty" style="padding:1rem">No games in the next 24 hours in your sports.</div>`;
  fillOdds(box);
  if (focused != null) box.querySelector(`[data-game="${focused}"]`)?.focus();
  clearTimeout(groupSports.t);
  groupSports.t = setTimeout(() => { scores.at = 0; groupSports(); }, 60e3);
}

// ------------------------------------------------------------------ arranging lists (groups, Favourites)
// Drag a row by its ⠿ handle (touch or mouse), or use ▲ ▼ on it (remote, keyboard). Saved as you go.
function makeReorderable(list, onChange, onDone) {
  list.classList.add("reordering");
  list.querySelectorAll("[data-key]").forEach((row) => {
    row.insertAdjacentHTML("afterbegin", `<span class="handle" aria-hidden="true">⠿</span>`);
    row.insertAdjacentHTML("beforeend", `<span class="mv"><button class="icon-btn" data-mv="-1" aria-label="Move up">▲</button><button class="icon-btn" data-mv="1" aria-label="Move down">▼</button></span>`);
    row.querySelector(".chev, .star")?.classList.add("hidden");
  });
  const rows = () => [...list.querySelectorAll("[data-key]")];
  const save = () => onChange(rows().map((r) => r.dataset.key));
  list.insertAdjacentHTML("beforebegin", `<div class="reorder-bar"><span class="grow small">Drag ⠿ or use ▲ ▼ to arrange.</span><button class="btn small-btn primary" data-done>Done</button></div>`);
  const bar = list.previousElementSibling;
  let drag = null;
  const onDown = (e) => {
    const h = e.target.closest(".handle");
    if (!h) return;
    e.preventDefault();
    drag = h.closest("[data-key]");
    drag.classList.add("dragging");
    h.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e) => {
    if (!drag) return;
    const y = e.clientY;
    for (const r of rows()) {
      if (r === drag) continue;
      const b = r.getBoundingClientRect(), mid = (b.top + b.bottom) / 2;
      const before = drag.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_PRECEDING;
      if (before && y < mid) { r.before(drag); break; }
      if (!before && y > mid) { r.after(drag); }
    }
    // Scroll when dragging near the top or bottom edge.
    const sc = list.closest(".sheet, .drawer") || document.scrollingElement;
    if (y < 90) sc.scrollBy(0, -12); else if (y > innerHeight - 70) sc.scrollBy(0, 12);
  };
  const onUp = () => { if (!drag) return; drag.classList.remove("dragging"); drag = null; save(); };
  list.addEventListener("pointerdown", onDown);
  list.addEventListener("pointermove", onMove);
  list.addEventListener("pointerup", onUp);
  list.addEventListener("pointercancel", onUp);
  list.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mv]");
    if (!b) return;
    e.stopPropagation();
    const row = b.closest("[data-key]"), all = rows(), i = all.indexOf(row), j = i + +b.dataset.mv;
    if (j < 0 || j >= all.length) return;
    +b.dataset.mv < 0 ? all[j].before(row) : all[j].after(row);
    b.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
    save();
  }, true);
  bar.querySelector("[data-done]").onclick = (e) => { e.stopPropagation(); onDone(); };
  focusSoon(list, "[data-mv]");
}
function reorderGroups(list = document.getElementById("grows"), done = () => render()) {
  if (!list || list.classList.contains("reordering")) return;
  makeReorderable(list, (keys) => {
    // Keep hidden groups' places too: arranged ones first, in the new order, then the rest.
    const rest = S.groupOrder.filter((id) => !keys.includes(id));
    S.groupOrder = [...keys, ...rest];
    ls.set("groupOrder", S.groupOrder);
  }, done);
}
function reorderFavs() {
  const box = document.getElementById("chs");
  box.innerHTML = S.favs.map((c) => `<div class="row" data-key="${c.id}">${logoBox(c.logo, c.name)}<div class="grow"><div class="title">${esc(c.name)}</div></div></div>`).join("");
  makeReorderable(box, (keys) => {
    const byId = new Map(S.favs.map((c) => [String(c.id), c]));
    S.favs = keys.map((k) => byId.get(k)).filter(Boolean);
    ls.set("favs", S.favs);
  }, () => render());
}

// ------------------------------------------------------------------ channel list
async function renderChannels(catId) {
  const name = catName(catId);
  $app.innerHTML = `<div class="topbar"><button class="nav-btn" data-a="back" aria-label="Back">‹</button><h1>${esc(name)}<div class="sub" id="cnt">Loading…</div></h1>
    ${catId === FAV && S.favs.length > 1 ? `<button class="chip small-chip" data-a="reorderfavs">⇅ Reorder</button>` : ""}
    <button class="icon-btn" data-a="search" aria-label="Search">🔍</button></div><div class="page"><div class="list" id="chs"></div></div>`;
  $app.onclick = onListClick;
  let list;
  try { list = await channelsOf(catId); } catch (e) { document.getElementById("cnt").textContent = e.message; return; }
  if (topScreen()?.cat !== catId) return;
  document.getElementById("cnt").textContent = plural(list.length, "channel");
  const box = document.getElementById("chs");
  if (!list.length) { box.innerHTML = `<div class="empty">${catId === FAV ? "Tap ☆ on any channel to add it here." : "Nothing here yet."}</div>`; return; }
  box.innerHTML = list.map((c, i) => channelRow(c, i)).join("");
  box._list = list;
  observeRows(box);
  if (S.sportsOn && now() - scores.at > 60e3) loadScores().catch(() => {});
  pinned.draw();
}
function channelRow(c, i) {
  const nn = nowNext(c.id), sc = nn.now ? scoreFor(c, nn.now) : "";
  return `<div class="row" data-i="${i}" data-id="${c.id}">${logoBox(c.logo, c.name)}
    <div class="grow"><div class="title">${esc(c.name)}</div>
      <div class="meta now ${nn.now ? "on" : ""}">${sc ? `<span class="gscore">${esc(sc)}</span> ` : ""}${esc(nn.now ? nn.now.title : bareName(c))}</div>
      <div class="progress"><i style="width:${pct(nn.now)}%"></i></div>
      <div class="meta next">${nn.next ? `Next ${fmtTime(nn.next.start)} · ${esc(nn.next.title)}` : ""}</div></div>
    <button class="star ${isFav(c.id) ? "on" : ""}" data-star="${i}" aria-label="Favourite">${isFav(c.id) ? "★" : "☆"}</button></div>`;
}
// New scores: the channel list's rows that show a game get the fresh score.
function listScores() {
  const box = document.getElementById("chs");
  if (!box?._list) return;
  box.querySelectorAll(".row[data-i]").forEach((r) => {
    const i = +r.dataset.i, c = box._list[i], nn = c && nowNext(c.id);
    if (nn?.now && (scoreFor(c, nn.now) || r.querySelector(".gscore"))) r.outerHTML = channelRow(c, i);
  });
}
function observeRows(box) {
  whenSeen(box.querySelectorAll(".row"), (r) => {
    const i = +r.dataset.i, c = box._list[i];
    loadEpg(c.id).then(() => { if (r.isConnected) r.outerHTML = channelRow(c, i); });
  }, { rootMargin: "300px" });
}
let searchGames = [], sportsView = []; // the games behind the cards on screen (search, Sports page and strip)
function onListClick(e) {
  if (e.target.closest("[data-a=reorderfavs]")) return reorderFavs();
  if (e.target.closest(".reordering")) return;
  const sg = e.target.closest("[data-sg]");
  if (sg) return watchGame(searchGames[+sg.dataset.sg]);
  const a = e.target.closest("[data-a]")?.dataset.a;
  if (a === "back") return back();
  if (a === "search") return push({ type: "search" });
  const box = e.target.closest("[id=chs],[id=res]");
  const star = e.target.closest("[data-star]");
  if (star && box) { const c = box._list[+star.dataset.star]; toggleFav(c); star.classList.toggle("on", isFav(c.id)); star.textContent = isFav(c.id) ? "★" : "☆"; return; }
  const row = e.target.closest("[data-i]");
  if (row && box) play(box._list[+row.dataset.i], box._list);
}

// ------------------------------------------------------------------ reminders: switch to a programme when it starts
// Reminders for guide shows (not games).
const progReminders = () => reminders.list.filter((r) => r.chan);
const reminders = {
  list: ls.get("reminders", []).filter((r) => r.start > now() - 10 * 60e3),
  key: (c, p) => `${c.id}:${p.start}`,
  has(c, p) { return reminders.list.some((r) => r.k === reminders.key(c, p)); },
  hasGame(g) { return reminders.list.some((r) => r.k === "game:" + g.id); },
  // A game card's 🔔: at the start it finds the best channel showing the game and switches to it.
  toggleGame(g, after) {
    const k = "game:" + g.id;
    if (g.tbd && !reminders.hasGame(g)) return toast("No start time yet. Set a reminder once it's announced");
    if (reminders.hasGame(g)) { reminders.remove(k); toast("Reminder removed"); after?.(); }
    else reminders.set(reminders.forGame(g), () => { toast(`🔔 Will switch to ${gameTitle(g)} ${isMine(g) ? `2 minutes before ${whenText(g)}` : `at ${whenText(g)}`}`); after?.(); });
  },
  forGame: (g) => ({ k: "game:" + g.id, start: g.start, title: gameTitle(g), game: g }),
  clash: (r) => reminders.list.filter((x) => x.start === r.start && x.k !== r.k),
  save() { ls.set("reminders", reminders.list); },
  remove(k) { reminders.list = reminders.list.filter((r) => r.k !== k); reminders.save(); },
  // Adds a reminder. Another one already set for the same start time? Ask which to keep.
  set(r, done) {
    const save = () => { reminders.list = [...reminders.list.filter((x) => x.start !== r.start), r]; reminders.save(); done?.(); };
    const old = reminders.clash(r);
    if (!old.length) return save();
    dialog(`<h3>🔔 Reminder clash</h3><div class="dim">At ${fmtTime(r.start)} you already have a reminder for:</div>
      <div style="margin:.6rem 0"><b>${old.map((x) => esc(x.title) + (x.chan ? ` <span class="dim small">· ${esc(x.chan.name)}</span>` : "")).join("<br>")}</b></div>
      <div class="dim">Replace it with <b>${esc(r.title)}</b>?</div>`,
      [["Don't set this reminder", () => toast("Kept your current reminder")], ["Replace", save, true]]);
  },
  toggle(c, p) {
    const k = reminders.key(c, p);
    if (reminders.has(c, p)) { reminders.remove(k); toast("Reminder removed"); return guide.redrawRows(); }
    reminders.set({ k, start: p.start, title: p.title, chan: { id: c.id, name: c.name, logo: c.logo, cat: c.cat } },
      () => { toast(`🔔 Will switch to ${c.name} at ${fmtTime(p.start)}`); guide.redrawRows(); });
  },
  // Games of teams you follow: the reminder comes 2 minutes before the start.
  early: (r) => (r.game && isMine(r.game) ? 2 * 60e3 : 0),
  check() {
    if (reminders.showing?.isConnected) return; // one at a time: the next one waits for this one to close
    // Game reminders belong to Sports mode: with it off they don't go off.
    const due = reminders.list.filter((r) => r.start - reminders.early(r) <= now() + 5e3 && r.start > now() - 10 * 60e3 && (S.sportsOn || !r.game));
    if (!due.length) return;
    // Sports snoozed: game reminders that come up in that time are skipped.
    const skip = reminders.sportsSnoozed() ? due.filter((x) => x.game) : [];
    const r = due.find((x) => !skip.includes(x));
    reminders.list = reminders.list.filter((x) => x !== r && !skip.includes(x));
    reminders.save();
    if (!r) return;
    if (r.game) return reminders.countdown(r, r.start > now() + 30e3 ? `Starts at ${fmtTime(r.start)}. Switching to the best channel` : "Starting now. Switching to the best channel", () => watchGame(r.game));
    const c = [...(S.all || []), ...[...S.byCat.values()].flat()].find((x) => x.id === r.chan.id) || r.chan;
    const list = S.byCat.get(c.cat) || [c]; // so Ch + / Ch − work after switching
    if (S.playing?.id === c.id && player.el) return toast(`🔔 ${r.title} is starting`);
    reminders.countdown(r, `Starting now on ${esc(c.name)}. Switching`, () => play(c, list));
  },
  // Snooze sports: no game reminders for 3 hours (until the time it shows).
  sportsSnoozed: () => ls.get("sportsSnooze", 0) > now(),
  // "Switching in 10…" with Watch / Dismiss (no switch) / Snooze sports (games only).
  countdown(r, what, go) {
    let n = 10;
    const snooze = () => {
      clearInterval(t);
      const until = now() + 3 * 3600e3;
      ls.set("sportsSnooze", until);
      toast(`💤 Sports reminders snoozed until ${fmtTime(until)}`);
    };
    const d = reminders.showing = dialog(`<h3>🔔 ${esc(r.title)}</h3><div class="dim">${what} in <b id="remN">${n}</b>…</div>${r.game ? `<div class="small dim" style="margin-top:.4rem">Snooze sports: no game reminders for 3 hours.</div>` : ""}`,
      [["▶ Watch", () => { clearInterval(t); go(); }, true], ["Dismiss", () => clearInterval(t)], ...(r.game ? [["💤 Snooze sports", snooze]] : [])]);
    const t = setInterval(() => {
      if (!d.isConnected) return clearInterval(t);
      d.querySelector("#remN").textContent = --n;
      if (n <= 0) { clearInterval(t); d.remove(); go(); }
    }, 1000);
    d.addEventListener("dismiss", () => clearInterval(t));
  },
};
setInterval(() => S.account && reminders.check(), 10e3);
function programDialog(c, p, list) {
  const on = reminders.has(c, p);
  dialog(`<h3>${esc(p.title)}</h3><div class="dim small">${dayLabel(p.start) ? dayLabel(p.start) + " · " : ""}${fmtTime(p.start)} – ${fmtTime(p.end)} · ${esc(c.name)}</div><p class="small">${esc(p.desc)}</p>`,
    [[on ? "🔕 Cancel reminder" : "🔔 Remind me", () => reminders.toggle(c, p)], [`▶ Watch ${c.name.slice(0, 22)} now`, () => play(c, list), true]]);
}

function channelSheet(c, list) {
  const items = (epgOf(c.id) || []).filter((p) => p.end > now()).slice(0, 8);
  sheet(`<div style="display:flex;gap:.8rem;align-items:center">${logoBox(c.logo, c.name)}<h3 style="margin:0">${esc(c.name)}</h3></div>
    <div class="game-btns"><button class="btn primary" data-s="watch">▶ Watch</button><button class="btn" data-s="fav">${isFav(c.id) ? "★ Remove favourite" : "☆ Favourite"}</button></div>
    ${!items.length ? `<div class="section-label">On now</div><div class="kv"><div class="k">${NOW_TAG}</div><div><b>${esc(bareName(c))}</b></div></div>` : ""}
    ${items.length ? `<div class="section-label">Coming up</div>${items.map((p, j) => `<div class="kv" ${p.start > now() ? `data-s="rem:${j}" tabindex="0" style="cursor:pointer"` : ""}><div class="k">${p.start <= now() ? NOW_TAG : fmtTime(p.start)}</div><div class="grow"><b>${reminders.has(c, p) ? "🔔 " : ""}${esc(p.title)}</b><div class="small dim">${esc(p.desc).slice(0, 160)}</div></div>${p.start > now() ? `<span class="small accent">${reminders.has(c, p) ? "Reminder on" : "🔔 Remind"}</span>` : ""}</div>`).join("")}` : ""}`,
  (k, close) => { close(); if (k === "watch") play(c, list); if (k === "fav") toggleFav(c); if (k.startsWith("rem:")) reminders.toggle(c, items[+k.slice(4)]); });
  loadEpg(c.id);
}

// ------------------------------------------------------------------ the guide
// Live score for a show on now that's a game in your sports, e.g. "NE 14–7 · 8:14 - 2nd".
function scoreFor(c, p) {
  if (!S.sportsOn || !scores.games.length) return "";
  const text = `${p.title} ${c.name}`.toLowerCase();
  const has = (t) => [t.name, t.full].some((n) => n && n.length > 2 && new RegExp(`\\b${reEsc(n.toLowerCase())}\\b`).test(text));
  const g = scores.games.find((x) => x.state === "in" && !x.event && has(x.away) && has(x.home));
  if (g) return `${g.away.abbr} ${g.away.score}–${g.home.score} ${g.home.abbr} · ${g.detail}`;
  // Golf: a golf show that names the tournament (or the PGA Tour) gets the round and the leader.
  if (!/\b(golf|pga)\b/.test(text)) return "";
  const lead = (x) => x.golf && x.state === "in" && (/pga tour/.test(text) || x.event.toLowerCase().split(/\s+/).some((w) => w.length > 3 && !GOLF_WORDS.has(w) && new RegExp(`\\b${reEsc(w)}\\b`).test(text)));
  const gg = scores.games.find(lead);
  return gg ? `⛳ ${golfLine(gg, true)}` : "";
}
const GOLF_WORDS = new Set(["the", "championship", "classic", "open", "tournament", "invitational", "presented", "golf", "tour", "challenge", "cup"]);
const guide = {
  forced: false,
  start: 0,
  list: [],
  cat: null,
  render() {
    const cat = guide.cat || S.lastGroup || S.cats.find((c) => !isAdultCat(c) && !S.hidden.includes(c.category_id))?.category_id || FAV;
    guide.cat = cat;
    const name = catName(cat);
    guide.start = Math.floor((now() - SLOT) / SLOT) * SLOT;
    const times = Array.from({ length: SLOTS }, (_, i) => `<div class="t">${fmtTime(guide.start + i * SLOT)}</div>`).join("");
    const pick = player.picking;
    $app.innerHTML = `<div class="guide ${pick ? "picking" : ""}">
      <div class="guide-head"><button class="nav-btn" data-a="drawer" aria-label="Groups">☰</button><span class="grp" data-a="drawer">${esc(name)} ▾</span><span class="spacer"></span>
        ${pick ? `<span class="pick-note">Pick screen 2</span><button class="btn small-btn" data-a="cancelpick">Cancel</button>` : `
        ${guide.forced ? `<button class="icon-btn" data-a="list" aria-label="List view" title="List view">☷</button>` : ""}
        ${liveBtn()}<button class="icon-btn" data-a="search" aria-label="Search">🔍</button><button class="icon-btn" data-a="settings" aria-label="Settings">⚙</button>`}</div>
      <div class="guide-scroll" id="gs"><div class="guide-grid" id="gg"><div class="g-times"><div class="corner"></div>${times}</div><div id="rows"><div class="empty">Loading…</div></div><div class="now-line" id="nl"></div></div></div>
      <button class="btn small-btn g-now-btn" data-a="now">◉ Now</button></div>
      ${home.drawer ? guide.drawerHtml() : ""}`;
    $app.onclick = guide.onClick;
    guide.fill(cat);
    if (S.sportsOn && now() - scores.at > 60e3) loadScores().then(() => guide.redrawRows()).catch(() => {});
    pinned.draw();
    guidePreview.update();
  },
  drawerHtml() {
    return `<div class="drawer-back" data-a="closedrawer"></div><div class="drawer">
      ${player.picking ? `<div class="tools"><span class="pick-note">Screen 2 · pick a group</span></div>` : `<div class="tools"><img class="brand" src="header_logo.png" alt="Envision"><span class="spacer"></span>${liveBtn()}<button class="icon-btn" data-a="search" aria-label="Search">🔍</button><button class="icon-btn" data-a="settings" aria-label="Settings">⚙</button></div>`}
      ${player.picking ? "" : `<div class="drawer-sub"><span class="section-label">Groups</span><button class="chip small-chip" data-a="reorder">⇅ Reorder</button></div>`}
      <div id="dgroups">${groupRows().filter((g) => !(player.picking && g.id === SPORTS)).map((g) => `<div class="item ${g.id === guide.cat ? "on" : ""}" data-g="${esc(g.id)}" ${g.icon ? "" : `data-key="${esc(g.id)}"`}>${g.icon ? esc(g.icon) + " " : ""}${esc(g.name)}${g.adult ? " 🔒" : ""}</div>`).join("")}</div></div>`;
  },
  async fill(cat) {
    let list;
    try { list = await channelsOf(cat); } catch (e) { document.getElementById("rows").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (guide.cat !== cat || !document.getElementById("rows")) return;
    guide.list = list;
    const rows = document.getElementById("rows");
    if (!list.length) { rows.innerHTML = `<div class="empty">${cat === FAV ? "No favourites yet." : "No channels."}</div>`; return; }
    rows.innerHTML = list.map((c, i) => `<div class="g-row" data-r="${i}"><div class="g-chan" data-play="${i}">${logoBox(c.logo, c.name)}<div class="nm">${esc(c.name)}</div></div><div class="g-progs" style="width:calc(var(--slot) * ${SLOTS})"></div></div>`).join("");
    whenSeen(rows.querySelectorAll(".g-row"), (r) => { const c = list[+r.dataset.r]; loadEpg(c.id).then(() => guide.drawRow(r, c)); },
      { root: document.getElementById("gs"), rootMargin: "400px" });
    // A show that started before the left edge keeps its title in view.
    const gs = document.getElementById("gs");
    let raf = 0;
    gs.addEventListener("scroll", () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; guide.stickTitles(); }); }, { passive: true });
    guide.placeNow(true);
  },
  drawRow(row, c) {
    if (!row.isConnected) return;
    const box = row.querySelector(".g-progs");
    const msPx = box.offsetWidth / SLOTS / SLOT, end = guide.start + SLOTS * SLOT, t = now();
    const progs = (epgOf(c.id) || []).filter((p) => p.end > guide.start && p.start < end);
    if (!progs.length) { box.innerHTML = `<div class="g-p none" style="left:0;width:${box.offsetWidth}px" data-play="${row.dataset.r}"><div class="ti">${esc(bareName(c))}</div></div>`; return; }
    box.innerHTML = progs.map((p, j) => {
      const l = Math.max(0, (p.start - guide.start) * msPx), w = Math.max(8, (Math.min(p.end, end) - Math.max(p.start, guide.start)) * msPx);
      const live = p.start <= t && p.end > t;
      const sc = live ? scoreFor(c, p) : "";
      return `<div class="g-p ${live ? "now" : ""}" style="left:${l}px;width:${w}px" data-prog="${row.dataset.r}:${j}"><div class="ti">${reminders.has(c, p) ? "🔔 " : ""}${esc(p.title)}</div><div class="tm">${sc ? `<span class="gscore">${esc(sc)}</span>` : `${fmtTime(p.start)} – ${fmtTime(p.end)}`}</div></div>`;
    }).join("");
    box._progs = progs;
    guide.stickTitles();
  },
  // Redraw the shows already drawn (reminder bells, live scores).
  redrawRows() {
    if (!document.getElementById("rows")) return;
    document.querySelectorAll(".g-row").forEach((row) => { const c = guide.list[+row.dataset.r]; if (c && row.querySelector(".g-progs")._progs) guide.drawRow(row, c); });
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
    const x = chanW + (now() - guide.start) / SLOT * slotW;
    nl.style.left = x + "px";
    if (scroll) { gs.scrollLeft = Math.max(0, x - chanW - slotW * 0.4); guide.stickTitles(); }
  },
  onClick(e) {
    const t = e.target;
    if (t.closest("[data-a=reorder]")) return reorderGroups(document.getElementById("dgroups"));
    if (t.closest(".reordering")) return;
    const g = t.closest("[data-g]");
    if (g) {
      const id = g.dataset.g;
      home.drawer = false;
      if (id === SPORTS) return openSports();
      return openCat(id, () => { guide.cat = id; guide.render(); setTimeout(focusFirst, 300); });
    }
    const a = t.closest("[data-a]")?.dataset.a;
    const go = (c) => { if (!player.picking) return play(c, guide.list); player.pendingSecond = c; history.back(); };
    if (a === "cancelpick") return history.back();
    if (a === "drawer") { home.drawer = true; guide.render(); return focusFirst(); }
    if (a === "closedrawer") { home.drawer = false; return guide.render(); }
    if (a === "live") return resumeLive();
    if (a === "search") { home.drawer = false; return push({ type: "search" }); }
    if (a === "settings") { home.drawer = false; return push({ type: "settings" }); }
    if (a === "now") return guide.placeNow(true);
    if (a === "list") { guide.forced = false; return render(); }
    const pl = t.closest("[data-play]");
    if (pl) return go(guide.list[+pl.dataset.play]);
    const pr = t.closest("[data-prog]");
    if (pr) {
      const [ri, j] = pr.dataset.prog.split(":").map(Number);
      const c = guide.list[ri], p = pr.parentElement._progs[j];
      if ((p.start <= now() && p.end > now()) || player.picking) return go(c);
      return programDialog(c, p, guide.list);
    }
  },
};
// While the guide is open: move the "now" line, and keep live scores fresh.
setInterval(async () => {
  if (!document.getElementById("nl") || document.hidden) return;
  guide.placeNow(false);
  if (S.sportsOn) { await loadScores(true).catch(() => {}); guide.redrawRows(); }
}, 30e3);

// ------------------------------------------------------------------ the player
let hlsLib = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
function loadHls() {
  hlsLib = hlsLib || loadScript("https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js").catch(() => { hlsLib = null; });
  return hlsLib;
}
// Settings → Playback → Buffer, as in the Android app: Normal changes channel fastest; Large and
// Largest keep more video ahead for slow or patchy connections.
const BUFFERS = {
  normal: { maxBufferLength: 20, maxMaxBufferLength: 40, liveSyncDurationCount: 2, backBufferLength: 10, maxBufferSize: 60e6 },
  large: { maxBufferLength: 45, maxMaxBufferLength: 90, liveSyncDurationCount: 3, backBufferLength: 15, maxBufferSize: 120e6 },
  largest: { maxBufferLength: 90, maxMaxBufferLength: 150, liveSyncDurationCount: 4, backBufferLength: 20, maxBufferSize: 200e6 },
};
function freeHls(video) {
  video._gen = (video._gen || 0) + 1; // a start still loading for this video gives up
  video._hls?.destroy();
  video._hls = null;
  video.onerror = null; // emptying it fires "error" on some browsers: that's not a channel failing
  video.removeAttribute("src");
}
function detach(video) {
  freeHls(video);
  video.pause();
  video.load();
}
// Data saver is on, or set to "on mobile data" and this device is on mobile data (or asked to save data).
function dataSaver() {
  if (S.saver === "on") return true;
  const n = navigator.connection;
  return S.saver === "mobile" && !!n && (n.type === "cellular" || n.saveData === true);
}
async function attach(video, c) {
  if (video.classList.contains("second")) video.parentElement.querySelector(".tag").textContent = player.audio === "second" ? "2 🔊" : "2";
  freeHls(video);
  const gen = video._gen;
  const url = streamUrl(c.id);
  // hls.js wherever the browser can feed video itself (Chrome, Edge, Firefox, Android, TVs);
  // the built-in player only where it can't (iPhone Safari).
  const mse = !!(window.MediaSource || window.ManagedMediaSource);
  if (mse) await loadHls();
  // While the player library loaded, this video may have been stopped or closed (the guide preview
  // when you pick a channel): starting it now would play sound from a video no one can see.
  if (video._gen !== gen || !video.isConnected) return;
  if (mse && window.Hls && Hls.isSupported()) {
    const saver = dataSaver();
    const h = new Hls({
      ...(BUFFERS[S.buffer] || BUFFERS.normal),
      ...(saver ? { maxBufferLength: 12, maxMaxBufferLength: 20, backBufferLength: 5, maxBufferSize: 20e6 } : {}),
      enableWorker: true, lowLatencyMode: false, startFragPrefetch: true,
      manifestLoadingMaxRetry: 4, levelLoadingMaxRetry: 6, fragLoadingMaxRetry: 8,
      fragLoadingTimeOut: 20000, manifestLoadingTimeOut: 15000, nudgeMaxRetry: 6,
    });
    video._hls = h;
    h.loadSource(url);
    h.attachMedia(video);
    // Data saver: the best quality up to 540p when a stream offers several.
    if (saver) h.on(Hls.Events.MANIFEST_PARSED, (_, d) => {
      const ok = d.levels.map((l, i) => ({ i, h: l.height || 0 })).filter((l) => l.h && l.h <= 540);
      h.autoLevelCapping = ok.length ? ok[ok.length - 1].i : 0;
    });
    let recovered = 0;
    h.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && recovered++ < 2) h.recoverMediaError();
      else if (d.type === Hls.ErrorTypes.NETWORK_ERROR && recovered++ < 2) h.startLoad();
      else player.failed(video, c);
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url;
    video.onerror = () => player.failed(video, c);
  } else {
    return player.failed(video, c);
  }
  video.play().catch(() => {
    // The browser wants a tap before playing with sound: start muted, show "Tap for sound".
    video.muted = true;
    video.play().then(() => video._fail || toast("Tap the picture for sound")).catch(() => {});
  });
}

const player = {
  el: null,
  list: [],              // the channels Ch + / Ch − step through
  game: null,            // the game this channel was opened for (offers 📌 Pin score)
  layout: "single",      // single · side · big · pip · stack
  audio: "main",         // which screen has the sound in Multiview
  controls: true,
  hideT: 0,
  zoom: { z: 1, x: 0, y: 0 }, // Pinch to zoom (scale, then the pan in px)
  noTap: 0,              // just after a swipe, pan or pinch: a click then isn't a tap
  picking: false,        // choosing screen 2 in the guide
  pendingSecond: null,
};
function play(c, list) {
  if (!c) return;
  // Picked from the search opened in the player: take the search screen away first, so Back works as normal.
  const t = topScreen();
  if (t?.type === "search" && t.live && !player.el) { t.live = false; const g = play.game; back(); setTimeout(() => { play.game = g; play(c, list); }, 80); return; }
  if (S.playing && S.playing.id !== c.id) S.previous = S.playing;
  S.playing = c;
  player.game = play.game || null;
  play.game = null;
  player.list = list || player.list || [c];
  addRecent(c);
  if (topScreen()?.type !== "player") {
    S.stack.push({ type: "player" });
    history.pushState({ depth: S.stack.length }, "");
    player.build();
  }
  player.tune(c);
}
const zoomTo = (z) => { player.zoom.z = Math.max(1, Math.min(4, z)); player.applyFormat(); };
const resetZoom = () => { player.zoom = { z: 1, x: 0, y: 0 }; player.applyFormat(); };
player.build = function () {
  guidePreview.stop(); // one stream at a time: the full player takes over
  document.querySelector(".player")?.remove();
  const el = document.createElement("div");
  el.className = "player";
  el.innerHTML = `<div class="screens"><div class="scr one"><video class="main audio" playsinline autoplay></video><span class="tag">1</span></div><div class="scr two hidden"><video class="second" playsinline autoplay muted></video><span class="tag">2</span></div></div>
    <div class="spinner" id="spin"></div><div class="p-msg hidden" id="pmsg"></div><div class="cast-msg" id="castmsg"></div><div id="pc"></div>`;
  document.body.appendChild(el);
  player.el = el;
  const v = el.querySelector("video.main");
  // Back from the mini player: some phones pause when its window closes, so keep playing here.
  // Mini player opened (by ⇲ or the browser's own button) or closed: show the full player again and keep
  // playing, unless it was closed from another app (then it stays paused until you come back).
  v.addEventListener("enterpictureinpicture", () => { if (!player.mini) setMini(true); });
  v.addEventListener("leavepictureinpicture", () => setTimeout(() => {
    if (player.closing || !player.el) { player.closing = false; return; }
    setMini(false);
    if (!document.hidden) v.play().catch(() => {});
  }, 300));
  ["waiting", "playing", "canplay"].forEach((ev) => v.addEventListener(ev, () => document.getElementById("spin")?.classList.toggle("hidden", ev !== "waiting")));
  el.addEventListener("click", (e) => {
    const main = el.querySelector("video.main");
    if (main.muted && player.layout === "single") { main.muted = false; }
    if (e.target.closest("[data-k]")) return player.key(e.target.closest("[data-k]").dataset.k);
    // Multiview: tapping the silent screen gives it the sound (and the channel buttons).
    const scr = e.target.closest(".scr");
    if (scr && player.layout !== "single" && !scr.querySelector("video").classList.contains("audio")) return player.setAudio(scr.querySelector("video").classList.contains("second") ? "second" : "main");
    if (now() < player.noTap) return; // the end of a swipe, pan or pinch, not a tap
    player.controls = !player.controls;
    player.drawControls();
  });
  let t0 = null, pinch = null, pan = null; // t0: where a one-finger swipe started
  const EDGE = 80; // px kept free at every edge for the phone's own gestures
  const pinchOn = () => player.format() === "pinch" && player.layout === "single";
  el.addEventListener("touchstart", (e) => {
    if (e.target.closest("#pc button, .pinned")) { t0 = null; return; }
    if (pinchOn() && e.touches.length === 2) {
      const [a, b] = e.touches;
      pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: player.zoom.z };
      t0 = null; pan = null; return;
    }
    t0 = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    pan = pinchOn() && player.zoom.z > 1.01 ? { ...t0, ox: player.zoom.x, oy: player.zoom.y } : null;
  }, { passive: true });
  el.addEventListener("touchmove", (e) => {
    if (pinch && e.touches.length === 2) {
      const [a, b] = e.touches;
      zoomTo(pinch.z * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d);
    } else if (pan && e.touches.length === 1) {
      player.zoom.x = pan.ox + (e.touches[0].clientX - pan.x);
      player.zoom.y = pan.oy + (e.touches[0].clientY - pan.y);
      player.applyFormat();
      t0 = null; player.noTap = now() + 400;
    }
  }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (pinch) { if (e.touches.length < 2) { pinch = null; player.noTap = now() + 400; } return; }
    pan = null;
    if (!t0) return;
    // Swipes: up = next channel down the group, down = the one above, right = guide, left = last channel.
    const { x, y } = t0, dx = e.changedTouches[0].clientX - x, dy = e.changedTouches[0].clientY - y;
    t0 = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 70) return;
    const sideways = Math.abs(dx) > Math.abs(dy);
    // Swipes that start at a screen edge belong to the phone: Back (sides), the status bar (top), Home (bottom).
    if (sideways ? (x < EDGE || x > innerWidth - EDGE) : (y < EDGE || y > innerHeight - EDGE)) return;
    player.noTap = now() + 400; // not a tap: leave the controls as they are
    if (!sideways) player.key(dy < 0 ? "down" : "up");
    else player.key(dx > 0 ? "guide" : "last");
  });
  // Mouse wheel zooms too when Pinch to zoom is chosen; double-click resets it.
  el.addEventListener("wheel", (e) => {
    if (!pinchOn() || e.target.closest("#pc")) return;
    e.preventDefault();
    zoomTo(player.zoom.z * (e.deltaY < 0 ? 1.1 : 0.9));
  }, { passive: false });
  el.addEventListener("dblclick", () => { if (pinchOn()) resetZoom(); });
  player.layout = "single";
  player.audio = "main";
  resetZoom();
  player.drawControls();
  pinned.draw();
  castTV.load();
  swipeHint(el);
  setTimeout(focusFirst, 0);
};
// The first time the player opens in a session (touch screens): how to swipe. Any tap closes it.
function swipeHint(el) {
  if (ss.get("swipeHint", false) || !matchMedia("(pointer: coarse)").matches) return;
  ss.set("swipeHint", true);
  const h = document.createElement("div");
  h.className = "p-hint";
  h.innerHTML = `<b>Swipe to get around</b>
    <div><span>↑</span> Swipe up: next channel down the list</div>
    <div><span>↓</span> Swipe down: channel above in the list</div>
    <div><span>→</span> Swipe right: open the guide</div>
    <div><span>←</span> Swipe left: last channel you watched</div>
    <div class="small dim tap">Tap anywhere to close</div>`;
  el.appendChild(h);
  anyTapCloses(h, () => h.remove());
}
// Boxes that any tap closes (the swipe tips, game Stats), wherever the tap lands. A tap, not a
// scroll: moving a finger to scroll leaves it open. The closing tap presses nothing underneath.
// keep: its own buttons, which still work. Keys: OK/Enter or Back close it, arrows move as usual.
// A dialog opened on top (like a reminder clash) gets its taps and keys as normal.
function anyTapCloses(el, close, keep) {
  let p0 = null;
  const on = (add) => [["pointerdown", down], ["pointerup", up], ["keydown", key]].forEach(([t, f]) => (add ? addEventListener : removeEventListener)(t, f, true));
  const eat = (e) => { e.preventDefault(); e.stopPropagation(); };
  const mine = (t) => { const m = t?.closest?.(".dim-back") || topModal(); return !m || m === el; };
  function done(e) {
    eat(e);
    addEventListener("click", eat, true); // the click that follows the tap
    setTimeout(() => removeEventListener("click", eat, true), 400);
    on(false);
    close();
  }
  const gone = () => (el.isConnected ? false : (on(false), true)); // it closed another way: back to normal
  function down(e) { p0 = gone() ? null : { x: e.clientX, y: e.clientY }; }
  function up(e) {
    const tap = p0 && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) < 20;
    p0 = null;
    if (tap && !gone() && mine(e.target) && !(keep && e.target.closest?.(keep))) done(e);
  }
  function key(e) {
    if (gone() || !mine(document.activeElement)) return;
    if (/^Arrow|^Tab$/.test(e.key) || ((e.key === "Enter" || e.key === " ") && keep && document.activeElement?.closest?.(keep))) return;
    done(e);
  }
  setTimeout(() => on(true), 250); // not the tap that opened it
}
// ---- Mini player: the channel keeps playing in a small window over other apps (Picture-in-Picture).
// On Android, Chrome and the installed app step back to the home screen, as if Home was pressed.
const audioVideo = () => player.el?.querySelector("video.audio") || player.el?.querySelector("video.main");
const exitMini = () => document.pictureInPictureElement && document.exitPictureInPicture().catch(() => {});
const MINI_OK = !!document.pictureInPictureEnabled || !!document.createElement("video").webkitSupportsPresentationMode;
async function miniPlayer() {
  const v = audioVideo();
  if (!v) return;
  if (document.pictureInPictureElement) return exitMini();
  if (v.readyState < 1) return toast("Wait for the channel to start, then try again");
  try {
    if (v.requestPictureInPicture) await v.requestPictureInPicture();
    else v.webkitSetPresentationMode("picture-in-picture");
    v.muted = false;
    setMini(true);
  } catch { toast("This browser can't show a mini player"); }
}
// While the mini player floats, the full-screen player steps aside: the guide or lists behind it are
// usable (pick a channel and the mini player switches to it), with a bar to open or close it.
// A web app can't press Home for you: swipe home or switch apps and the mini player stays on top.
function setMini(on) {
  player.mini = on;
  player.el?.classList.toggle("mini-out", on);
  document.getElementById("miniBar")?.remove();
  if (!on || !player.el) return;
  player.controls = false;
  player.drawControls();
  const bar = document.createElement("div");
  bar.id = "miniBar";
  bar.className = "mini-bar";
  bar.innerHTML = `<span class="mb-ic">⇲</span><div class="grow"><b>${esc(S.playing?.name || "")}</b><div class="small dim">Mini player · keeps playing over other apps</div></div>
    <button class="btn small-btn" data-mb="open">Open</button><button class="icon-btn" data-mb="close" aria-label="Close the mini player">✕</button>`;
  bar.onclick = (e) => {
    const k = e.target.closest("[data-mb]")?.dataset.mb;
    if (!k) return;
    if (k === "close") player.closing = true;
    exitMini();
    if (k === "close") { setMini(false); back(); }
  };
  document.body.appendChild(bar);
}
// What's playing, for the mini player, the lock screen and Bluetooth: ⏮ ⏭ change channel.
function mediaInfo(c) {
  const ms = navigator.mediaSession;
  if (!ms || !window.MediaMetadata) return;
  const nn = nowNext(c.id);
  ms.metadata = new MediaMetadata({ title: nn.now?.title || c.name, artist: c.name, album: "Envision", artwork: c.logo ? [{ src: c.logo, sizes: "512x512" }] : [] });
  if (mediaInfo.set) return;
  mediaInfo.set = true;
  const on = (a, fn) => { try { ms.setActionHandler(a, fn); } catch { /* not supported */ } };
  on("nexttrack", () => player.el && player.step(1));
  on("previoustrack", () => player.el && player.step(-1));
  on("play", () => audioVideo()?.play());
  on("pause", () => audioVideo()?.pause());
}
player.tune = function (c) {
  if (castTV.send(c)) { loadEpg(c.id).then(() => player.drawControls()); return player.drawControls(); }
  const v = player.el.querySelector("video.main");
  document.getElementById("pmsg").classList.add("hidden");
  document.getElementById("spin").classList.remove("hidden");
  attach(v, c);
  mediaInfo(c);
  presence.changed();
  if (player.mini) setMini(true); // the bar shows the new channel
  loadEpg(c.id).then(() => { player.drawControls(); if (S.playing === c) mediaInfo(c); });
  player.drawControls();
};
player.failed = function (video, c) {
  if (!video.isConnected) return; // the player (or preview) already closed
  if (video._fail) return video._fail();
  if (video.classList.contains("second")) {
    video.parentElement.querySelector(".tag").textContent = "2 · not playing";
    return toast(`${c.name} isn't playing right now. Use Change screen 2 to pick another.`);
  }
  document.getElementById("spin")?.classList.add("hidden");
  const m = document.getElementById("pmsg");
  m.classList.remove("hidden");
  m.innerHTML = `<b>${esc(c.name)} isn't playing right now.</b><div class="dim small" style="margin:.4rem 0 1rem">The channel may be down. Try again, or pick another.</div><button class="btn primary" data-k="retry">Try again</button>`;
};
player.drawControls = function () {
  const pc = document.getElementById("pc");
  const focusedKey = document.activeElement?.dataset?.k;
  if (!pc) return;
  clearTimeout(player.hideT);
  const c = player.audio === "second" && S.second ? S.second : S.playing;
  player.el?.classList.toggle("ctl", !!player.controls);
  if (!player.controls) { pc.innerHTML = `<button class="nav-btn p-back-only" data-k="back" aria-label="Back">‹</button>`; return; }
  const nn = nowNext(c.id);
  const multi = player.layout !== "single";
  pc.innerHTML = `<div class="p-top"><button class="nav-btn" data-k="back" aria-label="Back">‹</button>${logoBox(c.logo, c.name)}
      <div class="grow"><div class="ch">${esc(c.name)}</div><div class="show">${nn.now ? `${esc(nn.now.title)} · ${fmtTime(nn.now.start)} – ${fmtTime(nn.now.end)}` : esc(bareName(c))}</div></div>
      ${castTV.ready || castTV.airplay || castTV.session ? `<button class="icon-btn ${castTV.session ? "on" : ""}" data-k="cast" aria-label="${castTV.session ? "Casting: tap to stop" : "Cast to TV"}" title="${castTV.session ? "Casting" : "Cast to TV"}">${CAST_ICON}</button>` : ""}
      <button class="icon-btn" data-k="format" aria-label="Picture format: ${esc(FORMATS[player.format()].name)}" title="Picture format: ${esc(FORMATS[player.format()].name)}">▣</button>
      ${MINI_OK ? `<button class="icon-btn" data-k="mini" aria-label="Mini player" title="Mini player: keep watching over other apps">⇲</button>` : ""}
      <button class="icon-btn" data-k="fav" aria-label="Favourite">${isFav(c.id) ? "★" : "☆"}</button></div>
    <div class="p-chs"><button class="p-ch" data-k="up" aria-label="Channel up" title="Channel up">▲</button><button class="p-ch" data-k="down" aria-label="Channel down" title="Channel down">▼</button></div>
    <div class="p-bottom"><div class="p-bar"><i style="width:${pct(nn.now)}%"></i></div>
      <div class="p-keys">
        <button class="p-key" data-k="guide"><span class="ic">☷</span>Guide</button>
        <button class="p-key icon-only" data-k="last" aria-label="Last channel" title="Last channel"><span class="ic">↺</span></button>
        <button class="p-key icon-only" data-k="recents" aria-label="Recents" title="Recents"><span class="ic">🕘</span></button>
        ${canPin(player.game) ? `<button class="p-key" data-k="pin"><span class="ic">📌</span>${pinLabel(player.game).replace("📌 ", "")}</button>` : ""}
        ${multi ? `
        <button class="p-key" data-k="layout"><span class="ic">⧉</span>Layout: ${esc(LAYOUTS[player.layout]?.name || "")}</button>
        <button class="p-key" data-k="sound"><span class="ic">🔊</span>Sound: screen ${player.audio === "second" ? 2 : 1}</button>
        <button class="p-key" data-k="swap"><span class="ic">⇄</span>Swap screens</button>
        <button class="p-key" data-k="multi"><span class="ic">✎</span>Change screen 2</button>
        <button class="p-key" data-k="single"><span class="ic">✕</span>Single view</button>` : `<button class="p-key" data-k="multi"><span class="ic">⧉</span>Multiview</button>`}
        <button class="p-key icon-only p-search" data-k="search" aria-label="Search" title="Search"><span class="ic">🔍</span></button>
      </div></div>`;
  if (focusedKey) pc.querySelector(`[data-k="${focusedKey}"]`)?.focus();
  player.hideLater(usingKeys ? 9000 : 6000);
};
// The buttons hide by themselves after a while (each key press starts the wait again).
player.hideLater = (ms = 9000) => {
  clearTimeout(player.hideT);
  player.hideT = setTimeout(() => { player.controls = false; player.drawControls(); }, ms);
};
player.step = function (d) {
  const list = player.list?.length ? player.list : [S.playing];
  // Multiview: Ch + / Ch − change the screen you're listening to.
  if (player.audio === "second" && S.second) {
    const i = list.findIndex((x) => x.id === S.second.id);
    S.second = list[(i + d + list.length) % list.length];
    attach(player.el.querySelector("video.second"), S.second);
    addRecent(S.second);
    loadEpg(S.second.id).then(() => player.drawControls());
    return player.drawControls();
  }
  const i = list.findIndex((x) => x.id === S.playing.id);
  play.game = player.game;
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
    case "pin": return pinned.toggle(player.game); // redraws the buttons
    case "format": return player.formatSheet();
    case "mini": return miniPlayer();
    case "cast": return castTV.pick();
    case "fav": toggleFav(player.audio === "second" && S.second ? S.second : S.playing); break;
    case "full": ls.set("fullscreen", !document.fullscreenElement); goFullscreen(true); break;
    // Guide (button or swipe right): close the player and any lists under it, open the guide on this channel's group.
    case "guide": return toGuide(S.cats.some((x) => x.category_id === S.playing?.cat) ? S.playing.cat : null);
    case "recents": return toGuide(REC);
    // Search: the player closes to the search screen; Back from there (without picking anything) returns to this channel.
    case "search": back(); setTimeout(() => push({ type: "search", live: true }), 60); return;
    case "multi": return player.pickSecond();
    case "single": player.closeSecond(); break;
    case "layout": return player.layoutSheet();
    case "sound": player.setAudio(player.audio === "second" ? "main" : "second"); return;
    case "swap": player.swap(); break;
  }
  player.drawControls();
};
// ------------------------------------------------------------------ casting: Chromecast (Chrome) and AirPlay (Safari)
// (named castTV: the Cast SDK itself takes the global name "cast")
const CF = () => window.cast.framework;
// The cast icon (a screen with signal waves from its corner), so it isn't mixed up with 📺 Back to live.
const CAST_ICON = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5V6.5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-6"/><path d="M3 12.2a7.3 7.3 0 0 1 7.3 7.3"/><path d="M3 15.9a3.6 3.6 0 0 1 3.6 3.6"/><circle cx="3.6" cy="19.2" r="1.2" fill="currentColor" stroke="none"/></svg>`;
const castTV = {
  ready: false,   // a Cast device can be picked (Chrome with the Cast SDK)
  session: null,
  device: "",
  airplay: !!window.WebKitPlaybackTargetAvailabilityEvent,
  load() {
    if (castTV.loading || castTV.airplay || !window.chrome) return;
    castTV.loading = true;
    window.__onGCastApiAvailable = (ok) => {
      if (!ok || !window.cast?.framework) return;
      const ctx = CF().CastContext.getInstance();
      ctx.setOptions({ receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID, autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED });
      ctx.addEventListener(CF().CastContextEventType.SESSION_STATE_CHANGED, (e) => {
        const S_ = CF().SessionState;
        if (e.sessionState === S_.SESSION_STARTED || e.sessionState === S_.SESSION_RESUMED) {
          castTV.session = ctx.getCurrentSession();
          castTV.device = castTV.session?.getCastDevice()?.friendlyName || "your TV";
          if (player.el && S.playing) castTV.send(S.playing);
        }
        if (e.sessionState === S_.SESSION_ENDED) { castTV.session = null; castTV.local(true); }
      });
      castTV.ready = true;
      player.drawControls();
    };
    loadScript("https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1").catch(() => {});
  },
  // The Cast button: Chromecast picker, or AirPlay's picker on Apple devices.
  async pick() {
    if (castTV.airplay) {
      const v = player.el.querySelector("video.main");
      // AirPlay can't send hls.js video, so switch this screen to Safari's own player first.
      if (v._hls) { freeHls(v); v.src = streamUrl(S.playing.id); v.play().catch(() => {}); }
      return v.webkitShowPlaybackTargetPicker?.();
    }
    if (castTV.session) return dialog(`<h3>${CAST_ICON} Casting to ${esc(castTV.device)}</h3><div class="dim">${esc(S.playing?.name || "")}</div>`,
      [["Keep casting", null], ["Stop casting", () => CF().CastContext.getInstance().endCurrentSession(true), true]]);
    if (!castTV.ready) return toast("No Cast devices found. Use Chrome on the same Wi-Fi as your Chromecast or Google TV.");
    CF().CastContext.getInstance().requestSession().catch(() => {});
  },
  // Send a channel to the TV; this screen goes quiet and shows "Casting to …".
  send(c) {
    if (!castTV.session) return false;
    const info = new chrome.cast.media.MediaInfo(streamUrl(c.id), "application/x-mpegurl");
    info.streamType = chrome.cast.media.StreamType.LIVE;
    info.hlsSegmentFormat = chrome.cast.media.HlsSegmentFormat.TS;
    info.metadata = new chrome.cast.media.GenericMediaMetadata();
    info.metadata.title = c.name;
    if (c.logo) info.metadata.images = [new chrome.cast.Image(c.logo)];
    castTV.session.loadMedia(new chrome.cast.media.LoadRequest(info)).catch(() => toast(`Your TV couldn't play ${c.name}`));
    castTV.local(false);
    return true;
  },
  // Pause this screen while casting; pick up again when casting stops.
  local(on) {
    if (!player.el) return;
    const v = player.el.querySelector("video.main");
    player.el.classList.toggle("casting", !on);
    const m = document.getElementById("castmsg");
    if (m) m.innerHTML = on ? "" : `${CAST_ICON} Playing on ${esc(castTV.device)}`;
    if (on) { if (S.playing) player.tune(S.playing); } else detach(v);
    player.drawControls();
  },
};

// Picture format (like a TV's aspect button). Applies to the main screen in single view.
const FORMATS = {
  fit: { name: "Fit", hint: "Whole picture, black bars if needed" },
  fill: { name: "Fill", hint: "Fills the screen, trims the edges" },
  zoom: { name: "Zoom", hint: "Fills and zooms in a little more (removes black borders built into the picture)" },
  stretch: { name: "Stretch", hint: "Stretches to the screen's shape" },
  pinch: { name: "Pinch to zoom", hint: "Pinch (or mouse wheel) to zoom, drag to move, double-tap to reset" },
};
player.format = () => { const f = ls.get("format", "fit"); return FORMATS[f] ? f : "fit"; };
player.applyFormat = function () {
  if (!player.el) return;
  const f = player.format(), single = player.layout === "single";
  player.el.querySelectorAll("video").forEach((v) => {
    const main = v.classList.contains("main");
    const mode = single && main ? f : "fit";
    v.style.objectFit = mode === "fill" || mode === "zoom" ? "cover" : mode === "stretch" ? "fill" : "contain";
    const z = player.zoom;
    if (mode === "zoom") v.style.transform = "scale(1.2)";
    else if (mode === "pinch" && z.z > 1) {
      // keep the picture covering the screen while panning
      const mx = (innerWidth * (z.z - 1)) / 2, my = (innerHeight * (z.z - 1)) / 2;
      z.x = Math.max(-mx, Math.min(mx, z.x)); z.y = Math.max(-my, Math.min(my, z.y));
      v.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.z})`;
    } else v.style.transform = "";
  });
  player.el.classList.toggle("pinch", f === "pinch" && single);
};
player.formatSheet = function () {
  const cur = player.format();
  const d = sheet(`<h3>Picture format</h3><div class="list">${Object.entries(FORMATS).map(([k, f]) => `<div class="row ${cur === k ? "on" : ""}" data-s="${k}"><div class="badge">${cur === k ? "✓" : ""}</div><div class="grow"><div class="title">${esc(f.name)}</div><div class="meta">${esc(f.hint)}</div></div></div>`).join("")}</div>
    ${player.layout !== "single" ? `<div class="small dim" style="margin-top:.6rem">Multiview always shows the whole picture.</div>` : ""}`,
  (k, close) => {
    close();
    ls.set("format", k);
    resetZoom();
    player.drawControls();
    toast(`Picture: ${FORMATS[k].name}`);
  });
  focusSoon(d, ".row.on, .row");
};

// Multiview layouts (2 screens). Screen 1 is the big or left one; Swap trades their places.
const LAYOUTS = {
  side: { name: "Side by side", art: '<i style="left:4%;top:28%;width:44%;height:44%"></i><i class="b" style="left:52%;top:28%;width:44%;height:44%"></i>' },
  big: { name: "Big + small", art: '<i style="left:4%;top:12%;width:62%;height:76%"></i><i class="b" style="left:70%;top:32%;width:26%;height:36%"></i>' },
  pip: { name: "Picture-in-picture", art: '<i style="left:4%;top:10%;width:92%;height:80%"></i><i class="b" style="left:64%;top:16%;width:28%;height:28%"></i>' },
  stack: { name: "Top & bottom", art: '<i style="left:22%;top:6%;width:56%;height:42%"></i><i class="b" style="left:22%;top:52%;width:56%;height:42%"></i>' },
};
player.applyLayout = function () {
  const el = player.el;
  el.classList.remove("side", "big", "pip", "stack", "c-tl", "c-tr", "c-bl", "c-br", "p-s", "p-m", "p-l");
  if (player.layout !== "single") el.classList.add(player.layout, "c-" + (ls.get("pipCorner", "tr")), "p-" + (ls.get("pipSize", "m")));
  el.querySelector("video.second").parentElement.classList.toggle("hidden", player.layout === "single");
  el.querySelectorAll(".scr").forEach((x) => x.classList.toggle("multi", player.layout !== "single"));
  player.applyFormat();
};
player.layoutSheet = function () {
  const corner = ls.get("pipCorner", "tr"), size = ls.get("pipSize", "m");
  const d = sheet(`<h3>Multiview layout</h3><div class="dim small" style="margin-bottom:.7rem">Pick how the two screens sit. Tap a screen (or use Sound) to hear it.</div>
    <div class="lay-grid">${Object.entries(LAYOUTS).map(([k, l]) => `<button class="lay ${player.layout === k ? "on" : ""}" data-s="lay:${k}"><span class="art">${l.art}</span>${esc(l.name)}</button>`).join("")}</div>
    ${player.layout === "pip" ? `<div class="section-label">Small screen</div>
    ${chipRow([["tl", "↖ Top left"], ["tr", "↗ Top right"], ["bl", "↙ Bottom left"], ["br", "↘ Bottom right"]], corner, (k) => `data-s="corner:${k}"`)}
    ${chipRow([["s", "Small"], ["m", "Medium"], ["l", "Large"]], size, (k) => `data-s="size:${k}"`)}` : ""}
    <div class="game-btns" style="margin-top:1rem"><button class="btn" data-s="swap">⇄ Swap screens</button><button class="btn primary" data-s="done">Done</button></div>`,
  (k, close) => {
    const [what, v] = k.split(":");
    if (what === "lay") { player.layout = v; ls.set("multiLayout", v); }
    if (what === "corner") ls.set("pipCorner", v);
    if (what === "size") ls.set("pipSize", v);
    if (what === "swap") player.swap();
    player.applyLayout();
    player.drawControls();
    close();
    if (what !== "done") focusSoon(player.layoutSheet(), `[data-s="${k}"]`);
  });
  focusSoon(d, ".lay.on, .lay");
  return d;
};
// Multiview: pick screen 2 from the full guide (any group). The player stays playing underneath.
player.pickSecond = function () {
  player.picking = true;
  player.el.classList.add("behind");
  home.drawer = false;
  history.pushState({ depth: S.stack.length, pick: true }, "");
  showGuide();
  toast("Pick a channel for screen 2");
};
player.endPick = function () {
  player.picking = false;
  home.drawer = false;
  player.el?.classList.remove("behind");
  const c = player.pendingSecond;
  player.pendingSecond = null;
  if (c && player.el) {
    S.second = c;
    if (player.layout === "single") player.layout = ls.get("multiLayout", "side");
    player.applyLayout();
    attach(player.el.querySelector("video.second"), c);
    loadEpg(c.id);
  }
  player.controls = true;
  player.drawControls();
  pinned.draw();
  setTimeout(focusFirst, 0);
};
player.closeSecond = function () {
  const v = player.el.querySelector("video.second");
  detach(v);
  S.second = null;
  player.layout = "single";
  const one = player.el.querySelector("video.main").parentElement, two = v.parentElement;
  one.classList.add("one"); one.classList.remove("two"); two.classList.add("two"); two.classList.remove("one");
  player.applyLayout();
  player.setAudio("main");
};
player.setAudio = function (which) {
  player.audio = which;
  player.el.querySelectorAll("video").forEach((v) => {
    const on = v.classList.contains(which === "second" ? "second" : "main");
    v.muted = !on;
    v.classList.toggle("audio", on);
    v.parentElement.querySelector(".tag").textContent = (v.classList.contains("second") ? "2" : "1") + (on && player.layout !== "single" ? " 🔊" : "");
  });
  player.drawControls();
};
// Swap: the two screens trade places (no reload, so it's instant).
player.swap = function () {
  const [a, b] = player.el.querySelectorAll(".scr");
  const aOne = a.classList.contains("one");
  a.classList.toggle("one", !aOne); a.classList.toggle("two", aOne);
  b.classList.toggle("one", aOne); b.classList.toggle("two", !aOne);
};
function stopPlayer() {
  if (!player.el) return;
  presence.changed();
  setMini(false);
  exitMini();
  player.el.querySelectorAll("video").forEach(detach);
  player.el.remove();
  player.el = null;
  clearTimeout(player.hideT);
  player.picking = false;
}

// ---- Live preview in the guide (Settings → Guide, off by default). Sideways, the channel you last
// watched keeps playing in the guide's top right corner: as tall as the top of the screen to the
// bottom of the first row (so it grows with the text size), 16:9. Tap it to watch full screen.
// It sits above the groups menu, so it isn't dimmed, and stays live while the guide redraws.
const lastLive = () => S.playing || S.recents[0] || null;
// Back to that channel, full screen (from the preview or the 📺 button), closing the groups menu.
function resumeLive() {
  const c = lastLive();
  if (!c) return;
  home.drawer = false;
  play(c, player.list?.some((x) => x.id === c.id) ? player.list : guidePreview.list.length ? guidePreview.list : [c]);
}
// With the preview off (or upright): a 📺 button left of Search does the same.
const liveBtn = () => (lastLive() && !(ls.get("guidePreview", false) && home.guideMode())
  ? `<button class="icon-btn" data-a="live" aria-label="Back to ${esc(lastLive().name)}" title="Back to ${esc(lastLive().name)}">📺</button>` : "");
const guidePreview = {
  el: null, id: null, list: [],
  channel() {
    const on = ls.get("guidePreview", false) && home.guideMode() && !player.el && !topScreen() && document.querySelector("#app .guide");
    return on ? lastLive() : null;
  },
  update() {
    const c = guidePreview.channel();
    if (!c) return guidePreview.stop();
    let el = guidePreview.el;
    if (!el) {
      el = guidePreview.el = document.createElement("div");
      el.className = "guide-pv";
      el.innerHTML = `<video playsinline autoplay></video><div class="pv-msg hidden"></div><div class="pv-name"></div>`;
      el.querySelector("video")._fail = () => { const m = el.querySelector(".pv-msg"); m.textContent = "Not playing right now"; m.classList.remove("hidden"); };
      el.onclick = resumeLive;
      document.body.appendChild(el);
    }
    // Size: top of the screen to the bottom of the guide's first row.
    const gs = document.getElementById("gs"), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const h = Math.round(gs.getBoundingClientRect().top + (2.2 + 4) * rem), w = Math.round(h * 16 / 9);
    el.style.height = h + "px"; el.style.width = w + "px";
    document.querySelector(".guide-head").style.paddingRight = `calc(${w}px + .6rem)`; // Search and Settings move left
    el.querySelector(".pv-name").textContent = c.name;
    if (guidePreview.id !== c.id) {
      guidePreview.id = c.id;
      guidePreview.list = player.list?.some((x) => x.id === c.id) ? player.list : [c];
      el.querySelector(".pv-msg").classList.add("hidden");
      attach(el.querySelector("video"), c);
    }
  },
  stop() {
    if (!guidePreview.el) return;
    detach(guidePreview.el.querySelector("video"));
    guidePreview.el.remove();
    guidePreview.el = null; guidePreview.id = null;
    document.querySelector(".guide-head")?.style.removeProperty("padding-right");
  },
};

// ---- Check-ins for your usage panel (relay /hb, shown at RELAY/admin). Once a minute while signed in
// and the app is on screen or playing: a random id for this device, the username, the channel,
// the kind of device and the version. The relay adds the IP address and a rough location.
const presence = {
  timer: null, soon: null,
  id() { let d = ls.get("devId", null); if (!d) { d = crypto.randomUUID?.() || String(Math.random()).slice(2) + now(); ls.set("devId", d); } return d; },
  device() {
    const ua = navigator.userAgent, touch = navigator.maxTouchPoints > 0;
    if (/\b(SmartTV|GoogleTV|Android TV|AFT\w*|BRAVIA|CrKey|Tizen|Web0S|webOS)\b/i.test(ua)) return "TV";
    const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && touch) ? "iOS" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
    // Touch screens on Windows, Mac, Linux and Chromebooks are still computers.
    const kind = !touch || /Windows|Mac|ChromeOS|Linux/.test(os) ? "Computer" : Math.min(screen.width, screen.height) >= 600 ? "Tablet" : "Phone";
    return kind + (os ? " · " + os : "");
  },
  channel() {
    if (player.el && S.playing) return S.playing.name + (S.second ? " + " + S.second.name : "") + (player.el.classList.contains("mini-out") ? " (mini player)" : "");
    if (guidePreview.el && S.playing) return S.playing.name + " (guide preview)";
    return "";
  },
  send(bye) {
    if (!S.account || !CFG.RELAY) return;
    const body = JSON.stringify({ d: presence.id(), u: S.creds?.u || "", ch: bye ? "" : presence.channel(), dev: presence.device(), v: CFG.VERSION, x: +S.account.exp_date || undefined });
    const url = CFG.RELAY + (bye ? "/bye" : "/hb");
    if (bye && navigator.sendBeacon?.(url, new Blob([body], { type: "text/plain" }))) return;
    fetch(url, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain" } })
      .then((r) => (r.status === 200 && !bye ? r.json().then(presence.got) : null)).catch(() => {});
  },
  // The relay's reply: a stream left on too long is stopped, and messages from Envision are shown.
  got(x) {
    if (x?.kill && (player.el || guidePreview.el)) {
      guidePreview.stop();
      if (player.el) { if (topScreen()?.type === "player") back(); else stopPlayer(); }
      dialog(`<h3>Stream stopped</h3><div class="dim">${esc(x.why || "Your stream was stopped.")}</div>`, [["OK", null, true]]);
    }
    for (const m of x?.msgs || []) dialog(`<h3>📣 Message from Envision</h3><div style="white-space:pre-wrap;line-height:1.45">${esc(m.text)}</div>`, [["OK", null, true]]);
  },
  playing: () => !!player.el && !player.el.querySelector("video.main")?.paused,
  tick() { if (!document.hidden || presence.playing()) presence.send(); },
  start() { clearInterval(presence.timer); presence.send(); presence.timer = setInterval(presence.tick, 60e3); },
  stop() { presence.send(true); clearInterval(presence.timer); presence.timer = null; },
  // A channel change shows up in the panel within a few seconds, not at the next minute.
  changed() { clearTimeout(presence.soon); presence.soon = setTimeout(() => presence.timer && presence.send(), 3000); },
};
document.addEventListener("visibilitychange", () => { if (!presence.timer) return; if (!document.hidden) presence.send(); else if (!presence.playing()) presence.send(true); });
addEventListener("pagehide", () => presence.timer && presence.send(true));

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
      if (LAX_RE.test(text)) await laxScan().catch(() => {}); // lacrosse: look through the sports channels' guide too
      // Channel names first, then channels whose guide (loaded so far) mentions it.
      // Whole-word matches first ("tsn" finds TSN before SportsNet), then the rest.
      const wordRe = words.map((w) => new RegExp(`(^|[^a-z0-9])${reEsc(w)}`, "i"));
      const rank = (n) => wordRe.every((re) => re.test(n)) ? 0 : 1;
      const byName = all.filter((c) => hit(c.name)).sort((x, y) => rank(x.name) - rank(y.name)).slice(0, 80);
      const named = new Set(byName.map((c) => c.id));
      const byShow = all.filter((c) => !named.has(c.id) && (EPG.get(c.id)?.list || []).some((p) => p.end > now() && hit(p.title + " " + p.desc))).slice(0, 60);
      if (q.value.trim().toLowerCase() !== text) return;
      show(plural(byName.length + byShow.length, "channel"), [...byName, ...byShow]);
      // Today's games in your sports whose teams or event match.
      if (S.sportsOn) {
        const games = (await loadScores().catch(() => [])).filter((g) => hit(g.event || `${g.away.full} ${g.away.name} ${g.home.full} ${g.home.name} ${g.lgName} ${leagueOf(g)?.[2].split("/")[0] || ""}`));
        if (q.value.trim().toLowerCase() !== text || !games.length) return;
        searchGames = games;
        res.insertAdjacentHTML("afterbegin", `<div class="section-label">Games</div><div class="list">${games.slice(0, 8).map((g, i) => `<div class="row" data-sg="${i}"><div class="badge">${g.icon}</div><div class="grow"><div class="title">${esc(gameTitle(g))}</div><div class="meta">${g.state === "in" ? `<span class="pill">LIVE</span>${esc(g.golf ? golfLine(g) : g.detail)}` : g.state === "pre" ? whenText(g) : esc(g.golf ? golfLine(g) : g.detail)} · ${esc(g.lgName)}</div></div><span style="color:var(--accent)">▶</span></div>`).join("")}</div>`);
      }
    }, 250);
  };
}

function searchFor(text) {
  push({ type: "search" });
  setTimeout(() => { const q = document.getElementById("q"); if (q) { q.value = text; q.oninput(); } }, 30);
}

// ------------------------------------------------------------------ settings
function renderSettings(section, focusSel) {
  const sw = (on, key) => `<button class="switch ${on ? "on" : ""}" data-set="${key}" aria-pressed="${on}"></button>`;
  const chips = (list, attr, cur) => chipRow(list, cur, (k) => `data-${attr}="${k}"`);
  const row = (title, hint, right, attrs = "") => `<div class="set-row" ${attrs}><div class="grow"><div class="t">${title}</div>${hint ? `<div class="h">${hint}</div>` : ""}</div>${right}</div>`;
  const ui = S.account || {};
  const sections = ["General", "Account", "Guide", "Adult", "Playback", "Sports", "Community", "App"];
  $app.innerHTML = `<div class="topbar"><button class="nav-btn" data-a="back" aria-label="Back">‹</button><h1>Settings</h1></div>
  <div class="page">
    <div class="chips-bar">${sections.map((n) => `<button class="chip" data-jump="${n.toLowerCase()}">${n}</button>`).join("")}</div>
    <div class="section-label" id="s-general">General</div><div class="card">
      <div class="t" style="font-weight:600">Start screen</div>
      ${chips(STARTS.filter(([k]) => k !== "sports" || S.sportsOn), "start", startScreen())}
      <div class="h small dim" style="padding-bottom:.4rem">What Envision opens on.</div>
      ${row("Internet speed test", `<span id="speed">Checks how fast your connection is right now.</span>`, `<button class="btn small-btn" data-set="speed">Run</button>`)}</div>
    <div class="section-label" id="s-account">Account</div><div class="card">
      <div class="kv"><div class="k">Username</div><div>${esc(ui.username || S.creds?.u)}</div></div>
      <div class="kv"><div class="k">Status</div><div>${esc(ui.status || "")}</div></div>
      <div class="kv"><div class="k">Connections</div><div>${ui.active_cons != null ? `${esc(ui.active_cons)} of ${esc(ui.max_connections || "?")} in use` : esc(ui.max_connections || "")}</div></div>
      <img class="banner" src="order_now.png" alt="Order now: renew your subscription" data-set="order" style="margin:.7rem 0">
      <button class="btn small-btn" data-set="signout">Sign out</button></div>
    <div class="section-label" id="s-guide">Guide</div><div class="card">
      ${row("Text size", "Words, buttons, the guide and Settings. 100% is normal.", sizeStepper("data-size", "small-btn"))}
      ${S.size !== 100 ? `<button class="chip" data-size="reset">Back to 100%</button>` : ""}
      ${row("Programme reminders", progReminders().length ? `${plural(progReminders().length, "reminder")} set` : "None set. Tap a show that hasn't started to set one.", progReminders().length ? `<button class="btn small-btn" data-set="clearrem">Clear</button>` : "", 'style="margin-top:.8rem"')}
      ${row("Live preview in the guide", "Sideways: the channel you last watched keeps playing in the top right corner of the guide. Tap it to watch full screen.", sw(ls.get("guidePreview", false), "preview"), 'style="margin-top:.8rem"')}
      ${row("Groups", S.hidden.length ? `${S.cats.length - S.hidden.length} of ${S.cats.length} shown` : "All shown", `<button class="btn small-btn" data-set="groups">Show / hide</button><button class="btn small-btn" data-set="arrange">⇅ Reorder</button>`, 'style="margin-top:.8rem"')}</div>
    <div class="section-label" id="s-adult">Adult content</div><div class="card">
      ${row("Adult groups", S.adultPin ? "Shown with 🔒. Opening one asks for your PIN." : "Hidden. Set a PIN to show them, locked.", `<button class="btn small-btn" data-set="pin">${S.adultPin ? "Remove PIN" : "Set a PIN"}</button>`)}</div>
    <div class="section-label" id="s-playback">Playback</div><div class="card">
      <div class="t" style="font-weight:600">Video buffer</div>
      ${chips([["normal", "Normal"], ["large", "Large"], ["largest", "Largest"]], "buf", S.buffer)}
      <div class="h small dim" style="padding-bottom:.4rem">${{ normal: "Quickest channel changes; keeps about 20 seconds ahead.", large: "Keeps about 45 seconds ahead. For connections that slow down now and then.", largest: "Keeps up to 90 seconds ahead. For slow or patchy connections; channels take a little longer to start." }[S.buffer]}</div>
      <div class="t" style="font-weight:600;margin-top:.6rem">Data saver</div>
      ${chips([["off", "Off"], ["mobile", "On mobile data"], ["on", "Always on"]], "saver", S.saver)}
      <div class="h small dim" style="padding-bottom:.4rem">Uses less data: plays the lower quality (up to 540p) when a channel offers more than one, and keeps less video ahead.${S.saver === "mobile" && !navigator.connection ? " This browser can't tell when you're on mobile data, so it stays off here." : ""}</div>
      <div class="kv"><div class="k">Remote / keys</div><div class="small">Arrows move · OK/Enter selects · Back/Esc goes back · in the player ▲ ▼ change channel, OK shows the buttons · Backspace last channel · G guide · M multiview · F full screen</div></div></div>
    <div class="section-label" id="s-sports">Sports</div><div class="card">
      ${row("Sports mode", "Live games and scores, your sports above the groups, scores in the guide, odds, game reminders and pinned scores. Off hides all of it.", sw(S.sportsOn, "sports"))}
      ${S.sportsOn ? `
      ${row("Your sports", esc(pickedLeagues().map((l) => l[1]).join(", ") || "None"), `<button class="btn small-btn" data-set="leagues">Edit</button>`)}
      ${reminders.sportsSnoozed() ? row("💤 Sports reminders snoozed", `Until ${fmtTime(ls.get("sportsSnooze", 0))}`, `<button class="btn small-btn" data-set="unsnooze">Resume</button>`) : ""}
      ${row("Auto reminders for My teams", "A reminder 2 minutes before each of your teams' games, switching to the best channel.", sw(ls.get("autoRemOn", true), "autorem"))}
      ${row("★ My teams", S.myTeams.length ? esc(S.myTeams.map((t) => t.name).join(", ")) : "None yet. Pick the teams you follow.", `<button class="btn small-btn" data-set="teams">Edit</button>`)}
      ${ls.get("pinPos", null) ? row("Pinned score", "You moved it. Put it back in its usual place.", `<button class="btn small-btn" data-set="pinpos">Reset</button>`) : ""}` : ""}</div>
    <div class="section-label" id="s-community">Community</div><div class="card">
      <img class="banner" src="discord_join.png" alt="Join us on Discord" data-set="discord">
      <div class="small dim" style="margin-top:.5rem">News, help and channel updates from the Envision community.</div></div>
    <div class="section-label" id="s-app">App</div><div class="card">
      <div class="kv"><div class="k">Version</div><div>Envision web ${esc(CFG.VERSION || "")}</div></div>
      ${row(isStandalone() ? "Installed on this device" : "Install on this device", isStandalone() ? "Opens like an app from your home screen." : "Add Envision to your home screen or computer.", `<button class="btn small-btn" data-set="install">${isStandalone() ? "Info" : "Install"}</button>`)}
      ${row("Updates", `<span id="updState">Checks for a newer version each time it opens.</span>`, `<button class="btn small-btn" data-set="update">Check now</button>`)}
      ${document.documentElement.requestFullscreen && !isIOS ? row("Hide status bar and navigation bar", "Full screen on Android: the top bar (time, battery) and the bottom bar (Back, Home) stay hidden. Swipe from the edge to see them for a moment.", sw(ls.get("fullscreen", false), "full")) : ""}
      ${row("Changelog", "What changed in each version.", `<button class="btn small-btn" data-set="changelog">Show</button>`)}
      ${row("Clean site cache", `<span id="cacheSize">Checking how much is stored…</span><br>Removes saved app files and loaded guide data, then reloads. Your login, favourites and settings stay.`, `<button class="btn small-btn" data-set="cache">Clean</button>`)}
      ${row("Restart initial setup", "Runs the first-time questions again. You choose what to keep.", `<button class="btn small-btn" data-set="restart">Restart</button>`)}</div>
  </div>`;
  // After a change: redraw, keeping the place (and the highlight, for remotes).
  const again = renderSettings;
  $app.onclick = async (e) => {
    if (e.target.closest("[data-a=back]")) return back();
    const t = (attr) => e.target.closest(`[data-${attr}]`)?.dataset[attr];
    const j = t("jump");
    if (j) return document.getElementById("s-" + j)?.scrollIntoView({ behavior: "smooth" });
    const sz = t("size");
    if (sz) { setSize(sz === "reset" ? 100 : S.size + +sz); return again("guide", `[data-size="${sz}"]:not([disabled])`); }
    const st = t("start");
    if (st) { setPref("start", st); return again("general", `[data-start="${st}"]`); }
    const sv = t("saver");
    if (sv) { setPref("saver", sv); toast(sv === "off" ? "Data saver off" : "Data saver on · next channel you open"); return again("playback", `[data-saver="${sv}"]`); }
    const bf = t("buf");
    if (bf) { setPref("buffer", bf); return again("playback", `[data-buf="${bf}"]`); }
    const k = t("set");
    if (k === "unsnooze") { ls.del("sportsSnooze"); toast("Sports reminders are back on"); return again("sports", "[data-set=autorem]"); }
    if (k === "autorem") {
      const on = flip("autoRemOn", true);
      if (on) { ls.del("autoRem"); autoRemind(scores.games); } // set them for games already listed
      else {
        // Off: remove the reminders Envision set by itself (yours stay, even for your teams' games).
        const before = reminders.list.length;
        reminders.list = reminders.list.filter((r) => !r.auto);
        reminders.save();
        toast(`Auto reminders off${before > reminders.list.length ? `: removed ${plural(before - reminders.list.length, "reminder")}` : ""}`);
      }
      return again("sports", "[data-set=autorem]");
    }
    if (k === "preview") { flip("guidePreview", false); return again("guide", "[data-set=preview]"); }
    if (k === "full") {
      if (flip("fullscreen", false)) goFullscreen();
      else setTimeout(() => document.fullscreenElement && goFullscreen(true), 300);
      return again("app", "[data-set=full]");
    }
    if (k === "sports") {
      setPref("sportsOn", !S.sportsOn);
      if (!S.sportsOn) pinned.stop(); else if (S.pinned) pinned.start();
      return again("sports", "[data-set=sports]");
    }
    if (k === "pinpos") { ls.del("pinPos"); pinned.draw(); return again("sports", "[data-set=sports]"); }
    if (k === "order") return window.open(CFG.RENEW_URL, "_blank", "noopener");
    if (k === "discord") return window.open(CFG.DISCORD_URL, "_blank", "noopener");
    if (k === "leagues") return push({ type: "sports", tab: "pick" });
    if (k === "teams") return pickTeams(() => again("sports", "[data-set=teams]"));
    if (k === "groups") return pickGroups(() => again("guide", "[data-set=groups]"));
    if (k === "arrange") {
      const d = sheet(`<h3>Reorder groups</h3><div class="list" id="sgroups">${orderedCats().filter((c) => (!isAdultCat(c) || S.adultPin) && !S.hidden.includes(c.category_id)).map((c) => `<div class="row" data-key="${esc(c.category_id)}"><div class="grow"><div class="title">${esc(c.category_name)}</div></div></div>`).join("")}</div>`);
      return reorderGroups(d.querySelector("#sgroups"), () => d.remove());
    }
    if (k === "signout") return dialog(`<h3>Sign out?</h3><div class="dim">Favourites stay on this device.</div>`, [["Cancel", null], ["Sign out", () => { presence.stop(); login.clear(); S.creds = null; S.account = null; S.stack = []; pinned.stop(); render(); }, true]]);
    if (k === "pin") {
      if (S.adultPin) return askPin(() => { setPref("adultPin", ""); S.adultOpen = false; again("adult", "[data-set=pin]"); });
      return pinDialog("Choose a 4-digit PIN", (pin) => { setPref("adultPin", pin); again("adult", "[data-set=pin]"); });
    }
    if (k === "clearrem") {
      const n = progReminders().length;
      return dialog(`<h3>Clear ${plural(n, "programme reminder")}?</h3><div class="dim">Game reminders stay. This can't be undone.</div>`,
        [["Cancel", null], ["Clear", () => { reminders.list = reminders.list.filter((r) => !r.chan); reminders.save(); toast("Programme reminders cleared"); again("guide", "[data-jump=guide]"); }, true]]);
    }
    if (k === "cache") return cleanCache();
    if (k === "changelog") return changelog.show();
    if (k === "restart") return restartSetup();
    if (k === "speed") return speedTest();
    if (k === "update") return checkUpdate(true);
    if (k === "install") return askInstall();
  };
  showCacheSize();
  if (section) document.getElementById("s-" + section)?.scrollIntoView();
  if (focusSel && usingKeys) document.querySelector(focusSel)?.focus({ preventScroll: true });
}
// ---- App: the site's cache, and restarting the first-time setup
const fmtBytes = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
// How much this site stores (null when the browser doesn't say).
const storageUsed = async () => (await navigator.storage?.estimate?.().catch(() => null))?.usage ?? null;
// The app's saved files and service worker; then a reload that skips every cache.
async function clearAppCaches(unregister) {
  try {
    for (const k of await caches.keys()) await caches.delete(k);
    for (const r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await (unregister ? r.unregister() : r.update().catch(() => {}));
  } catch { /* not supported here */ }
}
const reloadFresh = () => location.replace(location.pathname + "?v=" + Date.now() + location.hash);
async function showCacheSize() {
  const el = document.getElementById("cacheSize");
  const u = await storageUsed();
  if (!el?.isConnected) return;
  if (u == null) { el.textContent = "This browser doesn't say how much is stored. Normal is under 5 MB."; return; }
  el.textContent = `${fmtBytes(u)} stored · ${u < 5e6 ? "normal (under 5 MB)" : u < 20e6 ? "a little high (normal is under 5 MB)" : "high: worth cleaning (normal is under 5 MB)"}`;
}
// Clean: saved app files (the offline copy), the service worker and everything loaded this visit.
// Login, favourites and settings are data, not cache, so they stay.
function cleanCache() {
  dialog(`<h3>Clean site cache?</h3><div class="dim">Envision reloads with fresh files. You stay signed in, and favourites and settings stay.<br><br><span class="small">Logos from channel websites are kept by the browser itself: clear those in your browser's settings if needed.</span></div>`,
    [["Cancel", null], ["Clean", async () => {
      toast("Cleaning…");
      ss.set("cleaned", await storageUsed());
      await clearAppCaches(true);
      reloadFresh();
    }, true]]);
}
// After a clean: say how much was freed.
(async () => {
  const before = ss.get("cleaned", undefined);
  if (before === undefined) return;
  ss.del("cleaned");
  const after = await storageUsed();
  setTimeout(() => toast(before != null && after != null && before > after ? `Cache cleaned · freed ${fmtBytes(before - after)}` : "Cache cleaned"), 1500);
})();
// What "Restart initial setup" can keep. Start screen and login always stay; everything else not
// listed (buffer, data saver, picture format, Multiview layout, pinned score, hidden games, full
// screen) goes back to how it was at the first start.
const KEEPS = [
  ["groups", "Groups shown and their order", ["hiddenGroups", "groupOrder"]],
  ["favs", "Favourite channels", ["favs"]],
  ["sports", "Your sports", ["leagues", "sportsOn"]],
  ["teams", "Favourite teams", ["myTeams", "autoRem", "autoRemOn"]],
  ["recents", "Recent channels", ["recents", "lastGroup"]],
  ["size", "Text size", ["size"]],
  ["pin", "Adult PIN", ["adultPin"]],
  ["reminders", "Reminders", ["reminders"]],
];
const RESET_ALWAYS = ["buffer", "saver", "format", "multiLayout", "pipCorner", "pipSize", "pinPos", "pinned", "hiddenGames", "fullscreen", "sportsSnooze", "guidePreview"];
function restartSetup() {
  const keep = Object.fromEntries(KEEPS.map(([k]) => [k, false])); // nothing kept unless you tick it
  const body = () => `<h3>Restart initial setup</h3><div class="dim small" style="margin-bottom:.7rem">Runs the first-time questions again. Tick what to keep: it stays saved and its question is skipped. Your login and start screen always stay.</div>
    <div class="list">${KEEPS.filter(([k]) => k !== "pin" || S.adultPin).map(([k, label]) => `<div class="row" data-s="${k}"><div class="badge">${keep[k] ? "✓" : ""}</div><div class="grow"><div class="title">${esc(label)}</div><div class="meta">${keep[k] ? "Keep" : "Start over"}</div></div></div>`).join("")}</div>
    <div class="small dim" style="margin:.6rem .2rem 0">Also back to normal: buffer, data saver, picture format, Multiview layout, pinned score, hidden games, sports snooze, guide preview.</div>
    <div class="game-btns sticky-btns" style="margin-top:1rem"><button class="btn" data-s="cancel">Cancel</button><button class="btn primary" data-s="go">Restart setup</button></div>`;
  const d = sheet(body(), (k, close) => {
    if (k === "cancel") return close();
    if (k === "go") {
      close();
      // Dropping the adult PIN needs the PIN, so a restart can't be used to get around it.
      return S.adultPin && !keep.pin ? askPin(() => resetSetup(keep)) : resetSetup(keep);
    }
    keep[k] = !keep[k];
    keepPlace(d, k, () => refill(d, body()));
  });
  focusSoon(d, ".row");
}
function resetSetup(keep) {
  for (const [k, , keys] of KEEPS) if (!keep[k]) keys.forEach((x) => ls.del(x));
  RESET_ALWAYS.forEach((x) => ls.del(x));
  ls.del("setup2");
  Object.assign(S, savedPrefs(), { adultOpen: false, stack: [] }); // back to the kept (or first-start) values
  if (!keep.reminders) { reminders.list = []; ls.del("autoRem"); } // your teams' games get their auto reminders again
  applySize();
  pinned.stop();
  hiddenGames.list = [];
  S.all = null; allPromise = null; scores.at = 0;
  guide.cat = null; home.drawer = false; guide.forced = false;
  history.replaceState({ depth: 0 }, "");
  render();
  firstLaunch(keep);
}
async function speedTest() {
  const out = document.getElementById("speed");
  out.textContent = "Testing…";
  try {
    const t0 = performance.now();
    const r = await fetch("https://speed.cloudflare.com/__down?bytes=20000000", { cache: "no-store" });
    const reader = r.body.getReader();
    let got = 0;
    const rate = () => got * 8 / ((performance.now() - t0) / 1000) / 1e6;
    for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.length; out.textContent = `Testing… ${Math.round(rate())} Mbps`; }
    const mbps = rate();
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
// Sheets get their own Back step (phone Back button, mouse Back, browser Back): Back closes the
// sheet, not the screen under it. Closing it any other way takes that step back out quietly.
let skipPop = 0;
const openSheet = () => [...document.querySelectorAll(".dim-back")].some((x) => x._popped === false);
const sheetHtml = (html) => `<div class="grab"></div>${html}`;
// Redraw a whole sheet's content (same sheet, same history step).
const refill = (d, html) => { d.querySelector(".sheet").innerHTML = sheetHtml(html); };
function sheet(html, onPick) {
  const d = document.createElement("div");
  d.className = "dim-back";
  d.innerHTML = `<div class="sheet">${sheetHtml(html)}</div>`;
  document.body.appendChild(d);
  history.pushState({ ...history.state, sheet: true }, "");
  d._popped = false;
  d.remove = () => {
    if (!d.isConnected) return;
    Element.prototype.remove.call(d);
    // Take the sheet's Back step out, unless something new (like the player) was opened on top of it.
    if (!d._popped) setTimeout(() => { if (history.state?.sheet && !openSheet()) { skipPop++; history.back(); } }, 0);
  };
  const close = () => d.remove();
  d.onclick = (e) => {
    if (e.target === d) return close();
    const s = e.target.closest("[data-s]");
    if (s) onPick?.(s.dataset.s, close);
  };
  return d;
}
// Run once when a sheet or dialog goes away: by tapping outside, pressing Back, or a "dismiss" event.
function onClose(d, fn) {
  let done = false;
  const once = () => { if (!done) { done = true; d.remove(); fn(); } };
  d.addEventListener("dismiss", once);
  d.addEventListener("click", (e) => { if (e.target === d) once(); });
  return once;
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
// Sports mode: you pick sports (leagues) and can follow teams. Live games, scores in the guide, odds,
// game reminders and a pinned score all come from here, and all of it is off when Sports mode is off.
// [id, name, ESPN path, icon, The Odds API key]
const LEAGUES = [ // most popular in North America first
  ["nfl", "NFL", "football/nfl", "🏈", "americanfootball_nfl"], ["nba", "NBA", "basketball/nba", "🏀", "basketball_nba"],
  ["mlb", "MLB", "baseball/mlb", "⚾", "baseball_mlb"], ["nhl", "NHL", "hockey/nhl", "🏒", "icehockey_nhl"],
  ["cfb", "College Football", "football/college-football", "🏈", "americanfootball_ncaaf"],
  ["cbb", "College Basketball", "basketball/mens-college-basketball", "🏀", "basketball_ncaab"],
  ["ufc", "UFC", "mma/ufc", "🥊"], ["mls", "MLS", "soccer/usa.1", "⚽", "soccer_usa_mls"],
  ["epl", "Premier League", "soccer/eng.1", "⚽", "soccer_epl"], ["nascar", "NASCAR", "racing/nascar-premier", "🏁"],
  ["pga", "PGA Tour", "golf/pga", "⛳"], ["wnba", "WNBA", "basketball/wnba", "🏀", "basketball_wnba"],
  ["f1", "Formula 1", "racing/f1", "🏁"], ["ucl", "Champions League", "soccer/uefa.champions", "⚽", "soccer_uefa_champs_league"],
  ["laliga", "La Liga", "soccer/esp.1", "⚽", "soccer_spain_la_liga"], ["seriea", "Serie A", "soccer/ita.1", "⚽", "soccer_italy_serie_a"],
  ["bund", "Bundesliga", "soccer/ger.1", "⚽", "soccer_germany_bundesliga"],
  ["nll", "NLL", "lacrosse/nll", "🥍"], ["pll", "PLL", "lacrosse/pll", "🥍"], ["clax", "College Lacrosse", "lacrosse/mens-college-lacrosse", "🥍"],
];
// Leagues made of teams (not UFC, racing or golf), so they have teams to follow.
const TEAM_LEAGUES = new Set(["nfl", "nba", "mlb", "nhl", "cfb", "cbb", "mls", "epl", "wnba", "ucl", "laliga", "seriea", "bund", "nll", "pll", "clax"]);
const leagueById = (id) => LEAGUES.find((l) => l[0] === id);
const leagueOf = (g) => leagueById(g.lg);
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
const pickedLeagues = () => LEAGUES.filter((l) => !S.leagues || S.leagues.includes(l[0]));
async function espn(path) {
  const url = ESPN + path;
  try { const r = await fetch(url); if (r.ok) return r.json(); } catch { /* falls back to the relay */ }
  const r = await fetch(`${RELAY}/espn?u=${encodeURIComponent(url)}`);
  if (!r.ok) throw new Error("Scores aren't available right now.");
  return r.json();
}
function parseGame(ev, lg) {
  const comp = ev.competitions?.[0] || {};
  const st = comp.status?.type || ev.status?.type || {};
  const o = comp.odds?.[0];
  // Playoffs: the round ("West Finals - Game 1", "AFC Wild Card Playoffs") and the series score.
  const note = comp.notes?.[0]?.headline || "";
  const ser = playoffSeries(comp.series);
  const post = ev.season?.type === 3 || ser || /playoff|final|wild card|round of|knockout|bowl|championship|semifinal|quarterfinal|divisional|conference|world series|stanley cup/i.test(note);
  const base = { round: post ? note : "", series: ser, id: ev.id, lg: lg[0], lgName: lg[1], icon: lg[3], state: st.state, detail: st.shortDetail || st.detail || "", start: Date.parse(ev.date), tbd: comp.timeValid === false,
    tv: (comp.broadcasts || []).flatMap((b) => b.names || []).join(", "),
    odds: o ? { book: o.provider?.name || "", line: o.details || "", ou: o.overUnder ?? "" } : null };
  const two = comp.competitors?.length === 2 && comp.competitors.every((c) => c.homeAway);
  if (!two) return { ...base, event: ev.shortName || ev.name || lg[1], words: [lg[1], ...(ev.name || "").split(/\s+/).filter((w) => w.length > 4)].slice(0, 4),
    golf: lg[2].startsWith("golf/") ? parseGolf(ev, comp, st) : null };
  const side = (h) => {
    const t = comp.competitors.find((c) => c.homeAway === h) || {};
    return { id: t.team?.id, name: t.team?.shortDisplayName || t.team?.displayName || "", full: t.team?.displayName || "", abbr: t.team?.abbreviation || "", logo: t.team?.logo || "", score: t.score ?? "", rec: t.records?.[0]?.summary || "" };
  };
  return { ...base, away: side("away"), home: side("home") };
}
// ---- Golf: the round and the leaderboard, from the scoreboard itself (ESPN has no golf game summary).
const toPar = (s) => (s === "E" ? 0 : /^[+-]?\d+$/.test(String(s)) ? +s : null);
function parseGolf(ev, comp, st) {
  const field = (comp.competitors || []).map((c) => {
    const ls = (c.linescores || []).filter((l) => l.period);
    const played = ls.filter((l) => l.value != null || l.linescores?.length);
    const cur = played[played.length - 1];
    return { id: c.id, order: c.order ?? 999, name: c.athlete?.displayName || "", short: c.athlete?.shortName || c.athlete?.displayName || "", flag: c.athlete?.flag?.href || "",
      score: c.score ?? "", par: toPar(c.score), rd: cur?.period || 0, holes: cur?.linescores?.length || 0, today: cur?.displayValue ?? "",
      rounds: ls.map((l) => (l.value != null && (!l.linescores || l.linescores.length >= 18) ? String(l.value) : "")) };
  }).sort((a, b) => a.order - b.order);
  const round = (comp.status || ev.status || {}).period || Math.max(0, ...field.map((p) => p.rd));
  const total = Math.max(4, ...field.map((p) => p.rounds.length));
  // Positions with ties (T3), from the score to par; players without one (cut, withdrawn) have none.
  for (const p of field) {
    if (p.par == null) { p.pos = ""; continue; }
    const better = field.filter((x) => x.par != null && x.par < p.par).length, same = field.filter((x) => x.par === p.par).length;
    p.pos = (same > 1 ? "T" : "") + (better + 1);
    // Not started this round yet: no "today" and no holes.
    if (round > p.rd) { p.today = ""; p.holes = -1; }
  }
  return { round, total, field, done: st.state === "post" };
}
const thruText = (p) => (p.holes < 0 || !p.holes ? "–" : p.holes >= 18 ? "F" : String(p.holes));
// "S. Scheffler -9", "S. Scheffler, R. McIlroy -9" or "3 tied at -9"
function golfLeader(gf) {
  const best = Math.min(...gf.field.filter((p) => p.par != null).map((p) => p.par));
  const top = gf.field.filter((p) => p.par === best);
  if (!top.length) return "";
  return top.length === 1 ? `${top[0].short} ${top[0].score}` : top.length === 2 ? `${top[0].short}, ${top[1].short} ${top[0].score}` : `${top.length} tied at ${top[0].score}`;
}
// One line for a golf event: "Round 2 of 4 · Leader: S. Scheffler -9" (short: "R2 · S. Scheffler -9")
function golfLine(g, short) {
  const gf = g.golf; if (!gf) return "";
  const lead = golfLeader(gf);
  if (g.state === "post") return lead ? `${short ? "Final" : "Final"} · ${gf.field.filter((p) => p.pos === "1").length > 1 ? "Leaders" : "Winner"}: ${lead}` : "Final";
  const rd = gf.round || 1;
  if (g.state === "pre") return short ? `R${rd}` : `Round ${rd} of ${gf.total}`;
  return short ? `R${rd}${lead ? ` · ${lead}` : ""}` : `Round ${rd} of ${gf.total}${lead ? ` · Leader: ${lead}` : ""}`;
}
// ESPN "series" (an object on the scoreboard, a list in a game summary) → the playoff series, if any.
function playoffSeries(x) {
  const s = (Array.isArray(x) ? x : [x]).find((v) => v?.type === "playoff");
  if (!s) return null;
  return { summary: s.summary || "", best: s.totalCompetitions || 0, done: !!s.completed, wins: Object.fromEntries((s.competitors || []).map((c) => [String(c.id), c.wins || 0])) };
}
// The series score, "OKC leads 3-2" (ESPN says "OKC leads series 3-2"), unless the round's own text
// already says it (no "Game 3 · OKC leads 2-1 · OKC leads 2-1").
const seriesExtra = (round, ser) => { const t = (ser?.summary || "").replace(/ series/i, ""); return t && !(round || "").toLowerCase().replace(/ series/g, "").includes(t.toLowerCase()) ? t : ""; };
// Today's games in your sports. Screens that refresh (Sports, the guide, the pinned score) share one
// request at a time, and at most one every 15 seconds.
const scores = { at: 0, games: [], p: null };
function loadScores(force) {
  if (scores.p) return scores.p;
  if (now() - scores.at < (force ? 15e3 : 30e3)) return Promise.resolve(scores.games);
  scores.p = Promise.all(pickedLeagues().map((lg) => espn(lg[2] + "/scoreboard").then((d) => (d.events || []).map((e) => parseGame(e, lg))).catch(() => [])))
    .then((out) => {
      // ESPN lists the whole week (NFL: Thursday's finals until next week) and, off-season, games months
      // away. Keep: live games, games in the coming week, and finals that started in the last 15 hours.
      scores.games = out.flat().filter((g) => g.state === "in" || (g.state === "pre" ? g.start < now() + 7 * 864e5 : g.start > now() - 15 * 36e5));
      scores.at = now();
      if (S.myTeams.length) autoRemind(scores.games);
      listScores();
      return scores.games;
    }).finally(() => { scores.p = null; });
  return scores.p;
}
// Games you dismissed (✕ on a card): kept out of the Sports row and the Sports page.
const hiddenGames = {
  list: ls.get("hiddenGames", []).filter((x) => x.start > Date.now() - 2 * 864e5),
  has: (g) => hiddenGames.list.some((x) => x.id === g.id),
  hide(g) {
    hiddenGames.list.push({ id: g.id, start: g.start });
    ls.set("hiddenGames", hiddenGames.list);
    if (reminders.hasGame(g)) reminders.remove("game:" + g.id);
  },
  showAll() { hiddenGames.list = []; ls.set("hiddenGames", []); },
};
const shown = (games) => games.filter((g) => !hiddenGames.has(g));
const gameTitle = (g) => g.event || `${g.away.name} at ${g.home.name}`;
const STATE_ORDER = { in: 0, pre: 1, post: 2 };
// ---- My teams: followed teams' games come first, are highlighted, and get a reminder by themselves.
const following = (lg, id) => S.myTeams.some((x) => x.key === `${lg}:${id}`);
const isMine = (g) => !g.event && (following(g.lg, g.home.id) || following(g.lg, g.away.id));
// Follow or stop following a team (t: { id, name, full, abbr, logo }).
function toggleTeam(lg, t, quiet) {
  const key = `${lg}:${t.id}`, had = following(lg, t.id);
  S.myTeams = had ? S.myTeams.filter((x) => x.key !== key) : [...S.myTeams, { key, lg, id: t.id, name: t.full || t.name, abbr: t.abbr, logo: t.logo }];
  setPref("myTeams", S.myTeams);
  if (!quiet) toast(had ? `Stopped following ${t.name}` : `★ Following ${t.name}: their games come first and get a reminder`);
  if (!had) autoRemind(scores.games);
}
// Every team in a league (ESPN), kept for the session.
const teamsCache = new Map();
function leagueTeams(lgId) {
  if (!teamsCache.has(lgId)) {
    teamsCache.set(lgId, espn(`${leagueById(lgId)[2]}/teams?limit=1000`).then((d) => (d.sports?.[0]?.leagues?.[0]?.teams || []).map(({ team: t }) => ({
      id: t.id, name: t.shortDisplayName || t.displayName || t.name, full: t.displayName || t.name, abbr: t.abbreviation || "", logo: t.logos?.[0]?.href || "",
    })).sort((a, b) => a.full.localeCompare(b.full))).catch((e) => { teamsCache.delete(lgId); throw e; }));
  }
  return teamsCache.get(lgId);
}
// ★ My teams: pick teams league by league (your sports first, in the same popularity order).
function pickTeams(onDone, first) {
  const lgs = LEAGUES.filter((l) => TEAM_LEAGUES.has(l[0]) && (pickedLeagues().includes(l) || S.myTeams.some((t) => t.lg === l[0])));
  if (!lgs.length) { toast("Pick a sport with teams first (NFL, NBA, NHL…)"); return onDone?.(); }
  let cur = lgs[0][0], filter = "", skippedTeams = false;
  const d = sheet(`<h3>${first ? "Any favourite teams?" : "★ My teams"}</h3>
    <div class="dim small" style="margin-bottom:.6rem">Tap teams to follow them: their games come first, are highlighted, and get a reminder by themselves.${first ? " You can set and change these later in Settings → Sports → My teams." : ""}</div>
    <div class="chips-bar" id="tlg">${lgs.map((l) => `<button class="chip" data-s="lg:${l[0]}">${l[3]} ${esc(l[1])}</button>`).join("")}</div>
    <label class="search-field small-search">🔍<input id="tq" type="search" placeholder="Find a team" autocomplete="off"></label>
    <div id="tgrid"><div class="empty">Loading teams…</div></div>
    <div class="game-btns sticky-btns"><span class="small dim grow" id="tcount"></span>${first ? `<button class="btn" data-s="skip">Skip</button>` : ""}<button class="btn primary" data-s="done">Done</button></div>`,
  async (k) => {
    if (k === "skip") { skippedTeams = true; return finish(); }
    if (k === "done") return finish();
    if (k.startsWith("lg:")) { cur = k.slice(3); filter = ""; d.querySelector("#tq").value = ""; return draw(); }
    if (k.startsWith("t:")) {
      const t = (await leagueTeams(cur)).find((x) => String(x.id) === k.slice(2));
      if (t) toggleTeam(cur, t, true);
      keepPlace(d, k, draw);
    }
  });
  const finish = onClose(d, () => {
    render();
    if (first && (skippedTeams || !S.myTeams.length)) toast("No teams picked. Add them any time in Settings → Sports → My teams.");
    onDone?.();
  });
  const draw = async () => {
    d.querySelectorAll("#tlg .chip").forEach((c) => c.classList.toggle("on", c.dataset.s === "lg:" + cur));
    d.querySelector("#tcount").textContent = S.myTeams.length ? `★ ${plural(S.myTeams.length, "team")}` : "";
    let teams;
    try { teams = await leagueTeams(cur); } catch { d.querySelector("#tgrid").innerHTML = `<div class="empty">Couldn't load the teams. Try again.</div>`; return; }
    const f = filter.toLowerCase();
    const match = teams.filter((t) => !f || t.full.toLowerCase().includes(f) || t.abbr.toLowerCase() === f);
    d.querySelector("#tgrid").innerHTML = match.length ? `<div class="team-grid">${match.map((t) => {
      const on = following(cur, t.id);
      return `<button class="team ${on ? "on" : ""}" data-s="t:${esc(t.id)}">${t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy">` : ""}${on ? "★ " : ""}${esc(t.name)}</button>`;
    }).join("")}</div>` : `<div class="empty">No team matches “${esc(filter)}”.</div>`;
  };
  d.querySelector("#tq").addEventListener("input", (e) => { filter = e.target.value.trim(); draw(); });
  draw();
  focusSoon(d, "#tlg .chip");
}
// Reminders for my teams' upcoming games, once each (if you remove one, it stays removed).
function autoRemind(games) {
  if (!ls.get("autoRemOn", true)) return; // turned off in Settings → Sports
  const done = new Set(ls.get("autoRem", []));
  // Your own reminders win: a team game that clashes with one is left alone (no prompt).
  const fresh = games.filter((g) => g.state === "pre" && !g.tbd && !hiddenGames.has(g) && g.start > now() && isMine(g) && !done.has(g.id));
  fresh.forEach((g) => done.add(g.id));
  ls.set("autoRem", [...done].slice(-300));
  const add = fresh.filter((g) => !reminders.hasGame(g) && !reminders.clash(reminders.forGame(g)).length);
  if (!add.length) return;
  add.forEach((g) => reminders.list.push({ ...reminders.forGame(g), auto: true }));
  reminders.save();
  toast(add.length === 1 ? `🔔 Reminder set: ${gameTitle(add[0])}, ${whenText(add[0])} (2 minutes before)` : `🔔 Reminders set for ${add.length} of your teams' games, 2 minutes before each`);
}
const sortGames = (list) => [...list].sort((a, b) => (isMine(b) - isMine(a)) || (STATE_ORDER[a.state] ?? 3) - (STATE_ORDER[b.state] ?? 3) || a.start - b.start);
// Clicks on game cards (Sports page and the Sports strip on the groups screen).
async function onGameClick(e, refresh) {
  const gk = e.target.closest("[data-gk]");
  if (gk) {
    const [k, i] = gk.dataset.gk.split(":"); const g = sportsView[+i];
    if (k === "watch") return watchGame(g), true;
    if (k === "feeds") return gameFeeds(g, await feedsFor(g).catch(() => [])), true;
    if (k === "pin") return pinned.toggle(g), true; // its buttons update themselves
    if (k === "remind") { reminders.toggleGame(g, refresh); return true; }
    if (k === "stats") return gameDetails(g), true;
    if (k === "hide") { hiddenGames.hide(g); toast(`Hidden: ${gameTitle(g)}. Show it again at the bottom of Sports → All games.`); refresh(); return true; }
  }
  const card = e.target.closest("[data-game]");
  if (card) { const g = sportsView[+card.dataset.game]; g.state === "in" ? watchGame(g) : gameDetails(g); return true; }
  return false;
}
// Every channel in the guide that names the game (both teams first, then either team's channel).
async function feedsFor(g) {
  const all = await allChannels();
  if (g.event) {
    const ws = g.words.map((w) => w.toLowerCase());
    return all.filter((c) => ws.some((w) => c.name.toLowerCase().includes(w))).slice(0, 30);
  }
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
  if (leagueOf(g)?.[2].startsWith("lacrosse/")) return [...both, ...one, ...(await laxInGuide(g, new Set([...both, ...one].map((c) => c.id))))].slice(0, 40);
  return [...both, ...one];
}
// Lacrosse is often not in channel names: look in the guide of the sports channels for a show on at game time
// that says lacrosse (or the league), the teams' shows first.
const LAX_CH = /\b(tsn|sportsnet|espn|abc|cbs|nbc|fox|fs1|fs2|tnt|tru ?tv|peacock|paramount|secn?|acc ?n|big ten|btn|cbc|tva|rds|lacrosse|nll|pll|plus|\+)/i;
const LAX_RE = /\blacrosse\b|\bNLL\b|\bPLL\b/i;
// The sports channels, with their guide loaded (kept 30 minutes, like every guide).
async function laxScan() {
  const all = (await allChannels()).filter((c) => LAX_CH.test(c.name)).slice(0, 80);
  await Promise.all(all.map((c) => loadEpg(c.id)));
  return all;
}
// Lacrosse on now or in the next 6 hours, from the guide (also leagues ESPN doesn't cover).
async function laxGuide() {
  const t = now(), out = [];
  for (const c of await laxScan()) for (const p of EPG.get(c.id)?.list || []) if (p.end > t && p.start < t + 6 * 3600e3 && LAX_RE.test(`${p.title} ${p.desc}`)) out.push({ c, p });
  return out.sort((a, b) => a.p.start - b.p.start).slice(0, 20);
}
let laxRows = [];
async function laxInGuide(g, skip) {
  const all = (await laxScan()).filter((c) => !skip.has(c.id));
  const lg = leagueOf(g), t = g.state === "in" ? now() : g.start + 60e3;
  const words = (x) => [x.full, x.name].filter((w) => w && w.length > 2).map((w) => w.toLowerCase());
  const teams = [...words(g.away), ...words(g.home)];
  const lax = new RegExp(`\\blacrosse\\b|\\b${lg[1]}\\b`, "i");
  const hits = [];
  for (const c of all) {
    const p = (EPG.get(c.id)?.list || []).find((x) => x.start <= t && x.end > t);
    if (!p) continue;
    const txt = `${p.title} ${p.desc}`;
    if (!lax.test(txt)) continue;
    hits.push({ c, team: teams.some((w) => txt.toLowerCase().includes(w)) });
  }
  return hits.sort((a, b) => b.team - a.team).map((h) => h.c);
}
async function watchGame(g) {
  toast("Finding a channel…");
  const f = await feedsFor(g).catch(() => []);
  if (!f.length) return gameFeeds(g, f);
  play.game = g;
  play(f[0], f);
}
function gameFeeds(g, feeds) {
  sheet(`<h3>${esc(gameTitle(g))}</h3>
    <div class="dim small" style="margin-bottom:.6rem">${feeds.length ? `Showing on ${plural(feeds.length, "channel")}. Pick another if one is down.` : "No channel in your guide names this right now."}${g.tv ? ` On TV: ${esc(g.tv)}.` : ""}</div>
    <div class="list">${feeds.map((c, i) => `<div class="row" tabindex="0" data-s="${i}">${logoBox(c.logo, c.name)}<div class="grow"><div class="title">${esc(c.name)}</div></div><span style="color:var(--accent)">▶</span></div>`).join("")}</div>
    <div class="game-btns" style="margin-top:.7rem">${canPin(g) ? `<button class="btn" data-s="pin" data-pinid="${esc(g.id)}">${pinLabel(g)}</button>` : ""}<button class="btn" data-s="search">🔍 Search the guide</button></div>`,
  (k, close) => {
    close();
    if (k === "pin") return pinned.toggle(g);
    if (k === "search") { searchFor(g.event ? g.words[0] : g.home.name); return; }
    play.game = g;
    play(feeds[+k], feeds);
  });
}
// ------------------------------------------------------------------ game details: score by period, odds, stats, standings
// The short odds line on a game card. ESPN's game list has it for some games; the rest are filled in
// as the cards come into view: ESPN's per-game odds first (DraftKings), then The Odds API (if set up).
const oddsLine = (g) => (g.odds?.line ? `${g.odds.live ? '<span class="pill">LIVE</span>' : ""}${esc(bookName(g.odds.book))}: ${esc(g.odds.line)}${g.odds.ou !== "" && g.odds.ou != null ? ` · O/U ${esc(g.odds.ou)}` : ""}` : "");
// One game's ESPN summary (score by period, odds, stats, standings), shared by the card and 📊 Stats.
const summaries = new Map(); // game id → { at, p }
function gameSummary(g, maxAge = 20e3) {
  const c = summaries.get(g.id);
  if (c && now() - c.at < maxAge) return c.p;
  const p = espn(`${leagueOf(g)[2]}/summary?event=${g.id}`).catch((e) => { summaries.delete(g.id); throw e; });
  summaries.set(g.id, { at: now(), p });
  return p;
}
const dkPick = (sum) => (sum.pickcenter || []).find((x) => /draft/i.test(x.provider?.name || "")) || sum.pickcenter?.[0];
const oddsCache = new Map(); // game id → { at, odds }
async function cardOdds(g) {
  const c = oddsCache.get(g.id);
  if (c && now() - c.at < (g.state === "in" ? 60e3 : 300e3)) return c.odds;
  let odds = null;
  try {
    const p = dkPick(await gameSummary(g, 60e3));
    if (p?.details || p?.spread != null) {
      const live = g.state === "in" && (p.pointSpread?.home?.live || p.moneyline?.home?.live);
      const ps = live ? p.pointSpread?.home?.live?.line : null;
      odds = { book: p.provider?.name || "", line: ps ? (String(ps).startsWith("+") ? `${g.away.abbr} -${String(ps).slice(1)}` : `${g.home.abbr} ${ps}`) : p.details || "", ou: (live && p.total?.over?.live?.line?.replace(/^o/, "")) || p.overUnder, live: !!live };
    }
  } catch { /* try the next source */ }
  if (!odds) odds = await oddsApi(g).catch(() => null);
  oddsCache.set(g.id, { at: now(), odds });
  return odds;
}
// The Odds API (the-odds-api.com), through the relay, which holds the key. DraftKings' lines.
const oddsApiLeague = new Map(); // league → { at, games }
async function oddsApi(g) {
  const sport = leagueOf(g)?.[4];
  if (!sport || oddsApi.off) return null;
  let c = oddsApiLeague.get(sport);
  if (!c || now() - c.at > 1800e3) {
    const r = await fetch(`${RELAY}/odds?sport=${sport}`);
    const games = r.ok ? await r.json().catch(() => null) : [];
    if (r.status === 404 || games === null) { oddsApi.off = true; return null; } // not set up in the relay
    c = { at: now(), games: Array.isArray(games) ? games : [] };
    oddsApiLeague.set(sport, c);
  }
  const same = (a, b) => a && b && (a.toLowerCase().includes(b.toLowerCase()) || b.toLowerCase().includes(a.toLowerCase()));
  const ev = (c.games || []).find((e) => same(e.home_team, g.home.full || g.home.name) && same(e.away_team, g.away.full || g.away.name));
  const bk = ev?.bookmakers?.find((b) => b.key === "draftkings") || ev?.bookmakers?.[0];
  if (!bk) return null;
  const mk = (k) => bk.markets?.find((m) => m.key === k)?.outcomes || [];
  const sp = mk("spreads").find((o) => o.point < 0) || mk("spreads")[0];
  const tot = mk("totals")[0];
  const fav = sp ? (same(sp.name, g.home.full || g.home.name) ? g.home.abbr : g.away.abbr) : "";
  const ml = mk("h2h").sort((a, b) => a.price - b.price)[0];
  return { book: bk.title || "DraftKings", line: sp ? `${fav} ${sp.point > 0 ? "+" : ""}${sp.point}` : ml ? `${ml.name} ${ml.price > 0 ? "+" : ""}${ml.price}` : "", ou: tot?.point ?? "", live: g.state === "in" };
}
// Fill odds lines on cards as they scroll into view.
function fillOdds(box) {
  // Watches the card: the empty odds line itself is hidden, so it can't be watched.
  whenSeen([...box.querySelectorAll("[data-odds]")].map((el) => el.closest(".game")), (card) => {
    const line = card.querySelector("[data-odds]"), g = sportsView[+line.dataset.odds];
    if (!g || (g.odds?.line && g.state !== "in")) return;
    cardOdds(g).then((o) => { if (o && line.isConnected) { g.odds = o; line.innerHTML = oddsLine(g); } });
  }, { rootMargin: "200px" });
}
const bookName = (b) => (/draft\s*kings/i.test(b) ? "DraftKings" : b || "Odds");
function oddsHtml(p, live) {
  if (!p) return "";
  // ESPN gives each line at the open, the current (close) line and, during games, a live line.
  const pick = (x) => x?.live || x?.close || x?.open || {};
  const row = (name, a, h, field) => `<tr><td>${name}</td><td>${esc(pick(a)[field] ?? "–")}</td><td>${esc(pick(h)[field] ?? "–")}</td><td class="dim">${esc(a?.open?.[field] ?? "")}${a?.open?.[field] ? " / " : ""}${esc(h?.open?.[field] ?? "")}</td></tr>`;
  const isLive = live && (p.moneyline?.home?.live || p.pointSpread?.home?.live || p.total?.over?.live);
  return `<div class="section-label">${esc(bookName(p.provider?.name))} ${isLive ? '<span class="pill">LIVE LINES</span>' : "odds"}</div>
    <table class="tbl"><tr><th></th><th>Away</th><th>Home</th><th class="dim">Open</th></tr>
      ${p.moneyline ? row("Moneyline", p.moneyline.away, p.moneyline.home, "odds") : `<tr><td>Moneyline</td><td>${esc(p.awayTeamOdds?.moneyLine ?? "–")}</td><td>${esc(p.homeTeamOdds?.moneyLine ?? "–")}</td><td></td></tr>`}
      ${p.pointSpread ? row("Spread", p.pointSpread.away, p.pointSpread.home, "line") : ""}
      ${p.pointSpread ? row("Spread odds", p.pointSpread.away, p.pointSpread.home, "odds") : ""}
      ${p.total ? `<tr><td>Total</td><td>${esc(pick(p.total.over).line ?? "–")} ${esc(pick(p.total.over).odds ?? "")}</td><td>${esc(pick(p.total.under).line ?? "–")} ${esc(pick(p.total.under).odds ?? "")}</td><td class="dim">${esc(p.total.over?.open?.line ?? "")}</td></tr>` : ""}
    </table>${p.details ? `<div class="small dim">${esc(p.details)}${p.overUnder != null ? ` · O/U ${esc(p.overUnder)}` : ""}</div>` : ""}`;
}
// A game's Stats: its buttons work, a tap anywhere else closes it.
async function gameDetails(g) {
  const d = sheet(`<div id="gd"><h3>${esc(gameTitle(g))}</h3><div class="empty">Loading…</div></div>`, (k, close) => {
    if (k === "watch") { close(); return watchGame(g); }
    if (k === "remind") { reminders.toggleGame(g, draw); return; }
    if (k === "pin") { pinned.toggle(g); return draw(); }
    if (k.startsWith("follow:")) { toggleTeam(g.lg, k.endsWith("0") ? g.away : g.home); return draw(); }
  });
  d.querySelector(".sheet").classList.add("wide");
  d.classList.add("peek");
  anyTapCloses(d, () => d.remove(), "[data-s]");
  let sum = null, timer = 0;
  const draw = () => (g.golf ? drawGolf() : drawTeams());
  // Golf: the scoreboard, from the scores already loaded (refreshed every 30 seconds while live).
  const drawGolf = () => {
    const box = d.querySelector("#gd");
    if (!box) return;
    const gf = g.golf, live = g.state === "in", rds = Array.from({ length: gf.total }, (_, i) => i + 1);
    box.innerHTML = `<h3>${esc(g.event)}</h3>
      <div class="dim small">${live ? '<span class="pill">LIVE</span>' : ""}${g.state === "pre" ? `${esc(golfLine(g))} · ${whenText(g)}` : esc(golfLine(g))}${g.tv ? ` · 📺 ${esc(g.tv)}` : ""}</div>
      <div class="game-btns">${g.state === "pre" ? `<button class="btn" data-s="remind">${reminders.hasGame(g) ? "🔔 Reminder set" : "🔔 Remind me"}</button>` : ""}<button class="btn primary" data-s="watch">▶ Watch</button>${canPin(g) && live ? `<button class="btn" data-s="pin" data-pinid="${esc(g.id)}">${pinLabel(g)}</button>` : ""}</div>
      <div class="section-label">${g.state === "post" ? "Final leaderboard" : g.state === "pre" ? "Field" : "Leaderboard"}</div>
      ${gf.field.length ? `<div class="golf-wrap"><table class="tbl golf"><tr><th>Pos</th><th class="pl">Player</th><th>Score</th>${g.state === "post" ? "" : "<th>Today</th><th>Thru</th>"}${rds.map((r) => `<th class="${r === gf.round && live ? "cur" : ""}">R${r}</th>`).join("")}</tr>
        ${gf.field.map((p) => `<tr><td>${esc(p.pos || "–")}</td><td class="pl">${p.flag ? `<img src="${esc(p.flag)}" alt="" loading="lazy">` : ""}<span class="full">${esc(p.name)}</span><span class="short">${esc(p.short)}</span></td><td><b class="${p.par < 0 ? "under" : ""}">${esc(p.score || "–")}</b></td>${g.state === "post" ? "" : `<td>${esc(p.today || "–")}</td><td>${esc(thruText(p))}</td>`}${rds.map((r) => `<td>${esc(p.rounds[r - 1] || "")}</td>`).join("")}</tr>`).join("")}</table></div>` : `<div class="empty">The field isn't out yet.</div>`}`;
    clearTimeout(timer);
    if (live) timer = setTimeout(load, 30e3);
  };
  const drawTeams = () => {
    const box = d.querySelector("#gd");
    if (!box) return;
    if (!sum) { box.innerHTML = `<h3>${esc(gameTitle(g))}</h3><div class="empty">Details aren't available for this one.</div>`; return; }
    const comp = sum.header?.competitions?.[0] || {};
    const st = comp.status?.type || {};
    const live = st.state === "in";
    const teams = (comp.competitors || []).slice().sort((a) => (a.homeAway === "away" ? -1 : 1));
    // Score by period
    const periods = Math.max(0, ...teams.map((t) => t.linescores?.length || 0));
    const lines = teams.length === 2 && periods ? `<table class="tbl score"><tr><th></th>${Array.from({ length: periods }, (_, i) => `<th>${i + 1}</th>`).join("")}<th>T</th></tr>
      ${teams.map((t) => { const logo = t.team?.logos?.[0]?.href || t.team?.logo; return `<tr><td>${logo ? `<img src="${esc(logo)}" alt="">` : ""}${esc(t.team?.abbreviation || "")}</td>${Array.from({ length: periods }, (_, i) => `<td>${esc(t.linescores?.[i]?.displayValue ?? "")}</td>`).join("")}<td><b>${esc(t.score ?? "")}</b></td></tr>`; }).join("")}</table>` : "";
    // Team stats side by side
    const bt = sum.boxscore?.teams || [];
    const away = bt.find((t) => t.homeAway === "away") || bt[0], home = bt.find((t) => t.homeAway === "home") || bt[1];
    const stats = away && home ? uniqBy(away.statistics, (s) => (s.label || s.name)?.toLowerCase()).slice(0, 12).map((s) => {
      const h = (home.statistics || []).find((x) => x.name === s.name);
      return `<tr><td>${esc(s.displayValue)}</td><td class="mid">${esc(s.label || s.name)}</td><td>${esc(h?.displayValue ?? "")}</td></tr>`;
    }).join("") : "";
    // Leaders
    const leaders = uniqBy(sum.leaders, (t) => t.team?.id || t.team?.abbreviation).map((t) => {
      const cats = uniqBy(t.leaders, (c) => c.displayName || c.name).slice(0, 3).map((c) => { const l = c.leaders?.[0]; return l ? `<div class="small"><span class="dim">${esc(c.displayName || c.name)}:</span> ${esc(l.athlete?.shortName || l.athlete?.displayName || "")} ${esc(l.displayValue || "")}</div>` : ""; }).join("");
      return cats ? `<div class="lead"><b>${esc(t.team?.abbreviation || t.team?.displayName || "")}</b>${cats}</div>` : "";
    }).join("");
    // Standings for both teams' divisions
    // Both teams in one division: ESPN can send it twice.
    const standings = uniqBy(sum.standings?.groups, (grp) => grp.header).map((grp) => {
      const entries = uniqBy(grp.standings?.entries, (e) => e.id || e.team);
      if (!entries.length) return "";
      const want = ["W", "L", "T", "OTL", "PTS", "PCT", "GB", "STRK"];
      const cols = want.filter((a) => entries[0].stats?.some((x) => x.abbreviation === a));
      return `<div class="small dim" style="margin:.5rem 0 .2rem">${esc(grp.header || "")}</div><table class="tbl"><tr><th></th>${cols.map((c) => `<th>${c}</th>`).join("")}</tr>
        ${entries.map((e) => `<tr class="${teams.some((t) => t.team?.id === e.id) ? "us" : ""}"><td>${esc(e.team)}</td>${cols.map((c) => `<td>${esc(e.stats.find((x) => x.abbreviation === c)?.displayValue ?? "")}</td>`).join("")}</tr>`).join("")}</table>`;
    }).join("");
    const odds = oddsHtml(dkPick(sum), live);
    const ser = playoffSeries(comp.series) || g.series;
    const round = sum.header?.gameNote || g.round;
    const pips = (t) => { const w = ser?.wins[String(t.id)] || 0, need = Math.ceil((ser?.best || 0) / 2); return need ? `<span class="pips">${"●".repeat(Math.min(w, need))}<i>${"○".repeat(Math.max(need - w, 0))}</i></span>` : ""; };
    const series = ser || round ? `<div class="section-label">🏆 Playoffs</div><div class="series-box">${round ? `<b>${esc(round)}</b>` : ""}
      ${ser ? `<div class="dim small">${esc([seriesExtra(round, ser), ser.best > 1 ? `Best of ${ser.best}` : "", ser.done ? "Series over" : ""].filter(Boolean).join(" · "))}</div>${g.event ? "" : [g.away, g.home].map((t) => `<div class="kv"><div class="grow">${t.logo ? `<img src="${esc(t.logo)}" alt="" class="mini-logo">` : ""}${esc(t.name)}</div>${pips(t)}<b>${ser.wins[String(t.id)] || 0}</b></div>`).join("")}` : ""}</div>` : "";
    box.innerHTML = `<h3>${esc(gameTitle(g))}</h3>
      <div class="dim small">${live ? '<span class="pill">LIVE</span>' : ""}${st.state === "pre" || !st.state ? whenText(g) : esc(st.shortDetail || st.detail || "")}${g.tv ? ` · 📺 ${esc(g.tv)}` : ""}</div>
      ${g.event ? "" : `<div class="choices follow">${[g.away, g.home].map((t, i) => { const on = following(g.lg, t.id); return `<button class="chip ${on ? "on" : ""}" data-s="follow:${i}">${on ? "★ Following" : "☆ Follow"} ${esc(t.name)}</button>`; }).join("")}</div>`}
      <div class="game-btns">${st.state === "pre" ? `<button class="btn" data-s="remind">${reminders.hasGame(g) ? "🔔 Reminder set" : "🔔 Remind me"}</button>` : ""}<button class="btn primary" data-s="watch">▶ Watch</button>${canPin(g) && live ? `<button class="btn" data-s="pin" data-pinid="${esc(g.id)}">${pinLabel(g)}</button>` : ""}</div>
      ${series}
      ${lines}
      ${odds}
      ${stats ? `<div class="section-label">${st.state === "pre" ? "Season averages" : "Team stats"}</div><table class="tbl cmp"><tr><th>${esc(away.team?.abbreviation || "")}</th><th></th><th>${esc(home.team?.abbreviation || "")}</th></tr>${stats}</table>` : ""}
      ${leaders ? `<div class="section-label">Leaders</div><div class="leads">${leaders}</div>` : ""}
      ${standings ? `<div class="section-label">Standings</div>${standings}` : ""}
      ${odds ? `<div class="small dim" style="margin-top:.8rem">Odds are for information only and can change at any time.</div>` : ""}`;
    clearTimeout(timer);
    if (live) timer = setTimeout(load, 20e3); // live score and lines refresh while this is open
  };
  const load = async () => {
    if (!d.isConnected) return;
    if (g.golf) { const x = (await loadScores(true).catch(() => [])).find((y) => y.id === g.id); if (x) g = x; return draw(); }
    try { sum = await gameSummary(g); } catch { /* keeps what it had */ }
    draw();
  };
  if (g.golf || !leagueOf(g)) draw();
  if (leagueOf(g)) load();
}
// A golf card: the tournament, its round and the top of the leaderboard.
function golfCard(g) {
  const gf = g.golf, top = gf.field.filter((p) => p.pos).slice(0, 3);
  return `<div class="tm"><div class="n" style="font-size:1.05rem">${esc(g.event)}</div></div><div class="golf-rd">⛳ ${esc(golfLine(g))}</div>
    ${g.state !== "pre" && top.length ? `<div class="golf-top">${top.map((p) => `<div><span class="pos">${esc(p.pos)}</span>${p.flag ? `<img src="${esc(p.flag)}" alt="" loading="lazy">` : ""}<span class="grow">${esc(p.short)}</span><b class="${p.par < 0 ? "under" : ""}">${esc(p.score)}</b><span class="thru">${g.state === "post" ? "" : esc(thruText(p))}</span></div>`).join("")}</div>` : ""}`;
}
const pinLabel = (g, short) => (S.pinned?.id === g.id ? (short ? "Unpin" : "Unpin score") : (short ? "📌 Pin" : "📌 Pin score"));
const canPin = (g) => S.sportsOn && g && (!g.event || !!g.golf) && g.state !== "post";
function gameCard(g, i) {
  const live = g.state === "in";
  const when = g.state === "pre" ? whenText(g) : g.golf ? (g.state === "post" ? "Final" : "") : esc(g.detail); // golf: the round is in the card
  const head = `<div class="hd"><span>${isMine(g) ? '<span class="accent">★</span> ' : ""}${g.icon} ${esc(g.lgName.toUpperCase())}</span><span class="${live ? "st" : ""}">${live ? '<span class="pill">LIVE</span>' : ""}${when}</span><button class="g-x" data-gk="hide:${i}" aria-label="Hide this game" title="Hide this game">✕</button></div>`;
  const body = g.golf ? golfCard(g) : g.event ? `<div class="tm"><div class="n" style="font-size:1.05rem">${esc(g.event)}</div></div>` : (() => {
    const team = (t, o) => `<div class="tm ${g.state === "post" && +t.score < +o.score ? "lose" : ""}">${t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy">` : ""}<div class="n">${esc(t.name)}<div class="rec">${esc(t.rec)}</div></div><div class="sc">${g.state === "pre" ? "" : esc(t.score)}</div></div>`;
    return team(g.away, g.home) + team(g.home, g.away);
  })();
  const po = g.round || g.series ? `<div class="po">🏆 ${esc(g.round || "Playoffs")}${seriesExtra(g.round, g.series) ? `<span> · ${esc(seriesExtra(g.round, g.series))}</span>` : ""}</div>` : "";
  return `<div class="game ${live ? "live" : ""} ${isMine(g) ? "mine" : ""}" tabindex="0" data-game="${i}">${head}${po}${body}
    ${g.tv ? `<div class="ft">📺 ${esc(g.tv)}</div>` : ""}
    ${g.event || g.state === "post" ? "" : `<div class="ft odds" data-odds="${i}">${oddsLine(g)}</div>`}
    <div class="game-btns">${g.state === "pre"
      ? `<button class="btn ${reminders.hasGame(g) ? "on" : ""}" data-gk="remind:${i}">${reminders.hasGame(g) ? "🔔 Set" : "🔔 Remind"}</button>`
      : `<button class="btn primary" data-gk="watch:${i}">▶ Watch</button>`}${canPin(g) && g.state === "in" ? `<button class="btn" data-gk="pin:${i}" data-pinid="${esc(g.id)}" data-short>${pinLabel(g, true)}</button>` : ""}<button class="btn" data-gk="stats:${i}">📊 ${g.state === "post" ? "Box score" : "Stats"}</button></div></div>`;
}
function leaguePickerHtml() {
  return `<div class="team-grid league-picker">${LEAGUES.map((l) => {
    const on = !S.leagues || S.leagues.includes(l[0]);
    return `<button class="team ${on ? "on" : ""}" data-lg="${l[0]}"><div style="font-size:1.8rem;margin-bottom:.3rem">${l[3]}</div>${on ? "✓ " : ""}${esc(l[1])}</button>`;
  }).join("")}</div>`;
}
// Tapping a sport in any picker turns it on or off and redraws that picker in place.
document.addEventListener("click", (e) => {
  const b = e.target.closest(".league-picker [data-lg]");
  if (!b) return;
  const id = b.dataset.lg, cur = S.leagues || LEAGUES.map((l) => l[0]);
  setPref("leagues", cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  scores.at = 0;
  const grid = b.closest(".league-picker");
  grid.outerHTML = leaguePickerHtml();
  document.querySelector(`.league-picker [data-lg="${id}"]`)?.focus({ preventScroll: true });
});
// First launch: pick your sports (or Skip, which also skips picking teams). onDone(skipped).
function askSports(onDone) {
  let skipped = false;
  const d = sheet(`<h3>Your sports</h3><div class="dim small" style="margin-bottom:.8rem">Tap the sports you want scores and live games for. You can set and change these later in Settings → Sports.</div>
    ${leaguePickerHtml()}
    <div class="game-btns sticky-btns" style="margin-top:1rem"><button class="btn" data-s="skip">Skip</button><button class="btn primary" data-s="done">Done</button></div>`,
  (k) => { skipped = k === "skip"; finish(); });
  const finish = onClose(d, () => {
    render();
    const none = skipped || !S.leagues?.length;
    if (none) toast("No sports picked. Set them up any time in Settings → Sports.");
    onDone?.(none);
  });
  focusSoon(d, "[data-lg]");
}
async function renderSports(top) {
  const tab = top.tab || "all";
  $app.innerHTML = `<div class="topbar"><button class="nav-btn" data-a="back" aria-label="Back">‹</button><h1>Sports<div class="sub" id="upd"></div></h1>
    <button class="icon-btn" data-a="search" aria-label="Search">🔍</button></div>
    <div class="page"><div class="chips-bar">
      <button class="chip ${tab === "all" ? "on" : ""}" data-tab="all">All games</button>
      <button class="chip ${tab === "mine" ? "on" : ""}" data-tab="mine">★ My teams<span class="live-dot hidden" id="mineDot" title="Live now"></span></button>
      <button class="chip ${tab === "pick" ? "on" : ""}" data-tab="pick">✎ Your sports</button></div>
    <div id="sp"><div class="empty">Loading scores…</div></div>
    <div class="small dim" style="margin-top:1rem">Hold a game (or right-click, or press Menu) for every channel showing it.</div></div>`;
  $app.onclick = async (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "back") return back();
    if (a === "search") return push({ type: "search" });
    if (a === "teams") return pickTeams(() => renderSports(top));
    if (a === "unhide") { hiddenGames.showAll(); return renderSports(top); }
    const lx = e.target.closest("[data-lax]");
    if (lx) { const r = laxRows[+lx.dataset.lax], chs = [...new Map(laxRows.map((x) => [x.c.id, x.c])).values()]; return r && play(r.c, chs); }
    const t = e.target.closest("[data-tab]");
    if (t) { top.tab = t.dataset.tab; return renderSports(top); }
    const uf = e.target.closest("[data-unfollow]");
    if (uf) { const x = S.myTeams[+uf.dataset.unfollow]; toggleTeam(x.lg, x); return renderSports(top); }
    onGameClick(e, () => renderSports(top));
  };
  if (tab === "pick") {
    const teams = S.myTeams.length ? `<div class="choices">${S.myTeams.map((t, i) => `<button class="chip on team-chip" data-unfollow="${i}">${t.logo ? `<img src="${esc(t.logo)}" alt="">` : ""}${esc(t.name)} ✕</button>`).join("")}</div>`
      : `<div class="dim small">None yet. Tap ✎ Edit to pick teams, or ☆ Follow in any game's 📊 Stats.</div>`;
    document.getElementById("sp").innerHTML = `<div class="sec-head plain"><span class="section-label">★ My teams</span><span class="grow"></span><button class="chip small-chip" data-a="teams">✎ Edit</button></div>${teams}
      <div class="small dim" style="margin:.3rem .2rem .2rem">Their games come first and are highlighted${ls.get("autoRemOn", true) ? ", and get a reminder 2 minutes before" : ""}.</div>
      <div class="section-label">Sports</div><div class="dim small" style="margin:0 .2rem .7rem">Tap to turn a sport on or off.</div>${leaguePickerHtml()}`;
    return;
  }
  let games;
  try { games = await loadScores(); } catch (e) { document.getElementById("sp").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (topScreen() !== top || !document.getElementById("sp")) return;
  document.getElementById("upd").textContent = `Updated ${fmtTime(scores.at)}`;
  // My teams: your teams' games and the events (UFC, racing, golf) in your sports. The red dot: one is live.
  const mineOrEvent = (g) => isMine(g) || !!g.event;
  document.getElementById("mineDot")?.classList.toggle("hidden", !games.some((g) => g.state === "in" && mineOrEvent(g) && !hiddenGames.has(g)));
  const inTab = tab === "mine" ? games.filter(mineOrEvent) : games;
  const list = sortGames(shown(inTab)), hid = inTab.length - list.length;
  sportsView = list;
  const sp = document.getElementById("sp");
  sp.innerHTML = (list.length ? `<div class="games">${list.map(gameCard).join("")}</div>`
    : `<div class="empty">${tab === "mine" ? (S.myTeams.length ? "No games for your teams this week." : "No teams picked yet. Pick them in ✎ Your sports.") : "No games this week in your sports."}</div>`)
    + (hid ? `<div class="hidden-note small dim">${plural(hid, "hidden game")} <button class="chip small-chip" data-a="unhide">Show again</button></div>` : "");
  fillOdds(sp);
  if (tab === "all" && pickedLeagues().some((l) => l[2].startsWith("lacrosse/"))) laxGuide().then((rows) => {
    if (topScreen() !== top || !rows.length || !document.getElementById("sp") || document.getElementById("laxg")) return;
    laxRows = rows;
    document.getElementById("sp").insertAdjacentHTML("beforeend", `<div class="section-label">🥍 Lacrosse in the guide</div><div class="list" id="laxg">${rows.map((r, i) => `<div class="row" tabindex="0" data-lax="${i}">${logoBox(r.c.logo, r.c.name)}<div class="grow"><div class="title">${esc(r.p.title)}</div><div class="meta">${r.p.start <= now() ? '<span class="pill">LIVE</span>' : ""}${esc(r.c.name)} · ${fmtTime(r.p.start)} – ${fmtTime(r.p.end)}</div></div><span style="color:var(--accent)">▶</span></div>`).join("")}</div>`);
  }).catch(() => {});
  clearTimeout(renderSports.t);
  renderSports.t = setTimeout(() => {
    if (topScreen() !== top || top.tab === "pick") return;
    const focused = document.activeElement?.dataset?.game ?? document.activeElement?.dataset?.gk;
    scores.at = 0;
    renderSports(top).then(() => { if (focused != null) document.querySelector(`[data-game="${focused}"],[data-gk="${focused}"]`)?.focus(); });
  }, 30e3);
}
// Hold (or right-click, or the remote's Menu key) a channel, guide cell or game for its options:
// channels get Watch / Favourite / reminders, games get every channel showing them.
const HOLD_SEL = "[data-game], [data-i], .guide [data-play], .guide [data-prog]";
document.addEventListener("contextmenu", async (e) => {
  const el = e.target.closest(HOLD_SEL);
  if (!el || player.picking) return;
  e.preventDefault();
  if (el.dataset.game != null) { const g = sportsView[+el.dataset.game]; return gameFeeds(g, await feedsFor(g).catch(() => [])); }
  if (el.dataset.i != null) { const box = el.closest("#chs, #res"); return box && channelSheet(box._list[+el.dataset.i], box._list); }
  const c = guide.list[+(el.dataset.play ?? el.dataset.prog.split(":")[0])];
  if (c) channelSheet(c, guide.list);
});
// Touch: Android sends its own "contextmenu" on a long press; iPhones don't, so this sends one.
let holdT = 0, lastCtx = 0;
document.addEventListener("contextmenu", () => { lastCtx = now(); }, true);
document.addEventListener("touchstart", (e) => {
  const card = e.target.closest(HOLD_SEL);
  if (!card) return;
  holdT = setTimeout(() => {
    holdT = -1;
    if (now() - lastCtx > 800) card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  }, 650);
}, { passive: true });
document.addEventListener("touchmove", () => clearTimeout(holdT), { passive: true });
document.addEventListener("touchend", (e) => { clearTimeout(holdT); if (holdT === -1) { e.preventDefault(); holdT = 0; } });

// A live score pinned on screen (tap it for Stats, Unpin or Watch).
const pinned = {
  timer: 0,
  game: null,
  toggle(g) {
    if (S.pinned?.id === g.id) { pinned.stop(); toast("Score unpinned"); return; }
    S.pinned = { id: g.id, lg: g.lg };
    ls.set("pinned", S.pinned);
    pinned.game = g;
    pinned.start();
    pinned.changed();
    toast("Score pinned · drag to move, tap for options");
  },
  // Pin / Unpin buttons on screen (cards, Stats, the player) follow the change wherever it was made.
  changed() {
    document.querySelectorAll("[data-pinid]").forEach((b) => { b.textContent = pinLabel({ id: b.dataset.pinid }, "short" in b.dataset); });
    if (player.el && !player.mini) player.drawControls();
  },
  start() {
    clearInterval(pinned.timer);
    const tick = async () => {
      if (!S.pinned || !S.sportsOn) return;
      const g = (await loadScores(true).catch(() => [])).find((x) => x.id === S.pinned.id);
      if (!g || g.state === "post") { if (g) toast(g.golf ? `${g.event}: ${golfLine(g)}` : `Final: ${g.away.abbr} ${g.away.score} – ${g.home.score} ${g.home.abbr}`); return pinned.stop(); }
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
    pinned.changed();
  },
  draw() {
    document.querySelector(".pinned")?.remove();
    const g = pinned.game;
    if (!g || !S.sportsOn) return;
    const el = document.createElement("div");
    el.className = "pinned" + (g.golf ? " golf" : "");
    // Golf: a small leaderboard (the top 5, the round and each player's holes played).
    if (g.golf) el.innerHTML = `<div class="ph"><span class="live-dot" style="margin:0"></span>${esc(g.event)}<span class="clk">${esc(golfLine(g, true).split(" · ")[0])}</span></div>${g.golf.field.filter((p) => p.pos).slice(0, 5).map((p) => `<div class="pr"><span class="pos">${esc(p.pos)}</span><span class="nm">${esc(p.short)}</span><b class="${p.par < 0 ? "under" : ""}">${esc(p.score)}</b><span class="thru">${esc(thruText(p))}</span></div>`).join("")}`;
    else el.innerHTML = `<span class="live-dot" style="margin:0"></span>${g.away.logo ? `<img src="${esc(g.away.logo)}" alt="">` : ""}${esc(g.away.abbr)} ${esc(g.away.score)} – ${esc(g.home.score)} ${esc(g.home.abbr)}${g.home.logo ? `<img src="${esc(g.home.logo)}" alt="">` : ""}<span class="clk">${esc(g.detail)}</span>`;
    // Drag it anywhere; the spot is remembered (as a share of the screen, so it survives rotating).
    const pos = ls.get("pinPos", null);
    const place = (x, y) => {
      const r = el.getBoundingClientRect();
      el.style.left = Math.max(4, Math.min(innerWidth - r.width - 4, x)) + "px";
      el.style.top = Math.max(4, Math.min(innerHeight - r.height - 4, y)) + "px";
      el.style.right = el.style.bottom = "auto"; el.style.transform = "none";
    };
    let drag = null, moved = false;
    el.addEventListener("pointerdown", (e) => { const r = el.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY }; moved = false; el.setPointerCapture(e.pointerId); });
    el.addEventListener("pointermove", (e) => {
      if (!drag) return;
      if (!moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 8) return;
      moved = true; el.classList.add("dragging");
      place(e.clientX - drag.dx, e.clientY - drag.dy);
    });
    const end = () => {
      if (drag && moved) { const r = el.getBoundingClientRect(); ls.set("pinPos", { x: r.left / innerWidth, y: r.top / innerHeight }); }
      drag = null; el.classList.remove("dragging");
    };
    el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
    el.addEventListener("click", (e) => { if (moved) { e.stopImmediatePropagation(); moved = false; } }, true);
    el.onclick = () => dialog(`<h3>${esc(gameTitle(g))}</h3><div class="dim">${esc(g.golf ? golfLine(g) : g.detail)}</div>`,
      [["📊 Stats", () => gameDetails(g)], ["Unpin", () => pinned.stop()], ["▶ Watch", () => watchGame(g), true]]);
    (player.el || document.body).appendChild(el);
    if (pos) place(pos.x * innerWidth, pos.y * innerHeight);
  },
};

// ------------------------------------------------------------------ remote / keyboard: arrows move, OK selects, Back goes back
// Works with TV remotes in a browser (Android TV, Fire TV, smart TVs), keyboards and game pads that
// send arrow keys. Touch and mouse work as usual; the blue focus ring only shows when keys are used.
const FOCUS_SEL = ".row, .g-chan, .g-p, .game, .drawer .item, .hint-card, .banner, .pinned, .team";
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) {
    if (n.nodeType !== 1) continue;
    if (n.matches?.(FOCUS_SEL) && !n.hasAttribute("tabindex")) n.tabIndex = 0;
    n.querySelectorAll?.(FOCUS_SEL).forEach((el) => { if (!el.hasAttribute("tabindex")) el.tabIndex = 0; });
  }
}).observe(document.body, { childList: true, subtree: true });

// A tap or click: keys are no longer in use (no focus ring) and the remembered column is forgotten.
let usingKeys = false;
addEventListener("pointerdown", () => { usingKeys = false; navX = null; document.documentElement.classList.remove("keys"); }, true);

function navScope() {
  const modal = topModal();
  if (modal) return modal;
  if (player.el && !player.picking && !player.mini) return player.el;
  if (document.querySelector(".drawer")) return document.querySelector(".drawer");
  return $app;
}
function focusables(scope) {
  return [...scope.querySelectorAll(`button:not([disabled]), input, [tabindex="0"]`)].filter((el) => {
    if (el.closest(".hidden")) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}
// Focus the first thing worth landing on when a screen opens with the remote.
function focusFirst() {
  navX = null;
  if (!usingKeys) return;
  const scope = navScope();
  if (scope === player.el) return scope.querySelector(".p-key")?.focus();
  const pick = scope.querySelector(".drawer .item.on, .row, .g-chan, .game, .team, .chip.on, [data-jump], input, .btn.primary, .p-key") || focusables(scope)[0];
  pick?.focus({ preventScroll: false });
}
function revealInGuide(el, dir) {
  const gs = document.getElementById("gs");
  if (!gs || !gs.contains(el)) return el.scrollIntoView({ block: "nearest", inline: "nearest" });
  const r = el.getBoundingClientRect(), box = gs.getBoundingClientRect();
  const chanRight = (document.querySelector(".g-times .corner")?.getBoundingClientRect().right) || box.left;
  const head = (document.querySelector(".g-times")?.getBoundingClientRect().bottom) || box.top;
  // Up and down never scroll sideways (a show that started earlier is already partly in view).
  // Left and right scroll only when too little of the show is showing to read it.
  if (!el.classList.contains("g-chan") && dir !== "up" && dir !== "down") {
    const shown = Math.min(r.right, box.right) - Math.max(r.left, chanRight);
    if (shown < Math.min(160, r.width - 4)) {
      if (r.left < chanRight + 4) gs.scrollLeft -= Math.min(chanRight + 8 - r.left, 160 - Math.max(0, shown));
      else gs.scrollLeft += Math.min(r.left - chanRight - 8, r.right - box.right + 24);
    }
  }
  if (r.top < head) gs.scrollTop -= head - r.top + 6;
  else if (r.bottom > box.bottom) gs.scrollTop += r.bottom - box.bottom + 6;
}
// Arrow keys move by lines: ▲ ▼ go to the nearest row above or below (never skipping one), and
// within it to the item closest to where you were across the screen (remembered, so going down a
// column of the guide or Settings stays in that column). ◀ ▶ move along the row.
let navX = null;
function move(dir) {
  const scope = navScope();
  const list = focusables(scope);
  const cur = document.activeElement;
  if (!cur || cur === document.body || !scope.contains(cur)) return focusFirst();
  const a = cur.getBoundingClientRect();
  const acx = (a.left + a.right) / 2, acy = (a.top + a.bottom) / 2;
  let best = null;
  if (dir === "up" || dir === "down") {
    const down = dir === "down";
    const cands = list.filter((el) => {
      if (el === cur) return false;
      const b = el.getBoundingClientRect();
      return down ? b.top >= a.bottom - 6 && (b.top + b.bottom) / 2 > acy + 4 : b.bottom <= a.top + 6 && (b.top + b.bottom) / 2 < acy - 4;
    }).map((el) => ({ el, r: el.getBoundingClientRect() }));
    // The sticky top bar always looks "above": only go there when nothing else is.
    const body = cands.filter((c) => !c.el.closest(".topbar, .reorder-bar"));
    if (body.length) cands.splice(0, cands.length, ...body);
    if (!cands.length) return;
    // The nearest line: the closest item, and everything that shares its line.
    const near = cands.reduce((m, c) => (down ? (c.r.top < m.r.top ? c : m) : (c.r.bottom > m.r.bottom ? c : m)));
    const line = cands.filter((c) => (down ? c.r.top < near.r.bottom - 4 : c.r.bottom > near.r.top + 4));
    const x = navX ?? acx;
    const dist = (c) => (x >= c.r.left && x <= c.r.right ? 0 : Math.min(Math.abs(x - c.r.left), Math.abs(x - c.r.right)));
    best = line.reduce((m, c) => (dist(c) < dist(m) ? c : m)).el;
    if (navX == null) navX = acx;
  } else {
    let bestScore = Infinity;
    for (const el of list) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      const bcy = (b.top + b.bottom) / 2;
      let main;
      if (dir === "right") { if (b.left < a.right - 6) continue; main = b.left - a.right; }
      else { if (b.right > a.left + 6) continue; main = a.left - b.right; }
      // Stay on the same line when there is something there.
      const sameLine = b.bottom > a.top + 4 && b.top < a.bottom - 4;
      const score = main + (sameLine ? 0 : 2000 + Math.abs(bcy - acy) * 3);
      if (score < bestScore) { bestScore = score; best = el; }
    }
  }
  if (!best) return;
  best.focus({ preventScroll: true });
  revealInGuide(best, dir);
  if (dir === "left" || dir === "right") { const r = best.getBoundingClientRect(); navX = (r.left + r.right) / 2; }
}
document.addEventListener("keydown", (e) => {
  const k = e.key;
  const typing = e.target.tagName === "INPUT" && e.target.type !== "checkbox";
  const isBack = k === "Escape" || k === "GoBack" || k === "BrowserBack" || (k === "Backspace" && !typing && !player.el);
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter"].includes(k) || isBack) { usingKeys = true; document.documentElement.classList.add("keys"); }

  // Back: close the top sheet or dialog, else the screen.
  if (isBack) {
    const modal = topModal();
    e.preventDefault();
    if (modal) { modal.remove(); modal.dispatchEvent(new Event("dismiss")); return; }
    if (document.querySelector(".drawer")) { home.drawer = false; guide.render(); return focusFirst(); }
    if (!S.stack.length && document.querySelector(".guide")) { home.drawer = true; guide.render(); return focusFirst(); }
    return back();
  }
  // The player: ▲ ▼ change channel while the buttons are hidden; OK or ◀ ▶ shows them.
  if (player.el && !player.picking && !player.mini && !document.querySelector(".dim-back")) {
    const tvKeys = { ChannelUp: "up", PageUp: "up", ChannelDown: "down", PageDown: "down", MediaLast: "last", Backspace: "last", f: "full", g: "guide", m: "multi" };
    if (tvKeys[k]) { e.preventDefault(); return player.key(tvKeys[k]); }
    if (!player.controls) {
      if (k === "ArrowUp" || k === "ArrowDown") { e.preventDefault(); return player.key(k === "ArrowUp" ? "up" : "down"); }
      if (k === "Enter" || k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); player.controls = true; player.drawControls(); return player.el.querySelector(".p-key")?.focus(); }
    } else {
      player.hideLater();
      if ((k === "ArrowUp" || k === "ArrowDown") && document.activeElement?.classList.contains("p-key")) {
        e.preventDefault();
        return player.key(k === "ArrowUp" ? "up" : "down");
      }
    }
  }
  if (k === "ContextMenu" || k === "Menu" || (k === "Enter" && e.repeat)) {
    const el = document.activeElement;
    if (el?.matches?.(HOLD_SEL)) { e.preventDefault(); el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); }
    return;
  }
  const dirs = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
  if (dirs[k]) {
    if (typing && (k === "ArrowLeft" || k === "ArrowRight")) return;
    e.preventDefault();
    return move(dirs[k]);
  }
  if (k === "Enter" && !typing) {
    const el = document.activeElement;
    if (el && el.tagName !== "BUTTON" && el !== document.body) { e.preventDefault(); el.click(); }
  }
});

// ------------------------------------------------------------------ updates and start
const vNum = (v) => String(v || "0").split(".").map(Number).reduce((a, n) => a * 1000 + (n || 0), 0);
// ---- Changelog: changelog.json in the GitHub repo, shown after an update and from Settings → App.
const changelog = {
  load: (fresh) => fetch(`changelog.json?v=${fresh ? Date.now() : CFG.VERSION}`, { cache: fresh ? "no-store" : "default" }).then((r) => r.json()).catch(() => []),
  html: (list) => list.map((e) => `<div class="cl-ver"><b>Version ${esc(e.v)}</b><span class="dim small"> · ${esc(new Date(e.date + "T12:00").toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }))}</span></div>
    ${e.img ? `<img class="cl-img" src="${esc(e.img)}" alt="">` : ""}<ul class="cl-list">${e.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`).join(""),
  async show(since) {
    const all = await changelog.load(), list = since ? all.filter((e) => vNum(e.v) > vNum(since) && vNum(e.v) <= vNum(CFG.VERSION)) : all;
    if (!list.length) return since ? null : toast("Couldn't load the changelog right now");
    // A centred box, clear of the toasts at the bottom of the screen.
    dialog(`<h3>${since ? `What's new in ${esc(CFG.VERSION)}` : "Changelog"}</h3><div class="cl-box">${changelog.html(list)}</div>`, [[since ? "Got it" : "Close", null, true]]);
  },
  // After an update: the changes since the version this device had before (new installs: nothing).
  afterUpdate() {
    const seen = ls.get("seenVersion", "3.9"); // set up before the changelog existed (3.9): show 4.0's notes once
    ls.set("seenVersion", CFG.VERSION);
    if (seen && vNum(seen) < vNum(CFG.VERSION)) setTimeout(() => changelog.show(seen), 1200);
  },
};
// Updates: the site is served from GitHub, so ask it for the newest config.js and compare versions.
// Old tabs and installed copies that were opened before an update find out here.
async function checkUpdate(manual) {
  const status = (t) => { const el = document.getElementById("updState"); if (el) el.textContent = t; };
  status("Checking…");
  let latest = null;
  try {
    const t = await fetch(`config.js?check=${Date.now()}`, { cache: "no-store" }).then((r) => r.text());
    latest = t.match(/VERSION:\s*["']([\d.]+)["']/)?.[1];
  } catch { /* offline */ }
  const cur = CFG.VERSION;
  if (!latest) return status("Couldn't check right now.");
  if (vNum(latest) <= vNum(cur)) { status(`Up to date (${cur}).`); if (manual) toast(`You have the newest version (${cur})`); return; }
  status(`Version ${latest} is available.`);
  if (checkUpdate.asked && !manual) return;
  checkUpdate.asked = true;
  const news = (await changelog.load(true)).filter((e) => vNum(e.v) > vNum(cur)).slice(0, 3);
  dialog(`<h3>Update available</h3><div class="dim">Envision ${esc(latest)} is out (you have ${esc(cur)}). Update now? It only takes a moment.</div>
    ${news.length ? `<div class="cl-box">${changelog.html(news)}</div>` : ""}`,
    [["Later", null], ["Update", () => applyUpdate(), true]]);
}
async function applyUpdate() {
  toast("Updating…");
  await clearAppCaches(false);
  reloadFresh();
}
setTimeout(() => checkUpdate(false), 4000);
setInterval(() => checkUpdate(false), 60 * 60e3);
document.addEventListener("visibilitychange", () => { if (!document.hidden && now() - (checkUpdate.last || 0) > 10 * 60e3) { checkUpdate.last = now(); checkUpdate(false); } });

(async function start() {
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
  if (!S.creds) return renderLogin();
  $app.innerHTML = `<div class="login"><img class="logo" src="logo_square.png" alt="Envision"><div class="spinner"></div></div>`;
  try { await signIn(); } catch (e) { renderLogin(e.message); }
})();
