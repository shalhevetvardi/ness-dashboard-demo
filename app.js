/* ============================================================
   NESS control center — frontend logic (Journey 1: approval)
   Vanilla JS, no build step. Talks to the FastAPI backend at /api/*.
   Three channels share one item contract: story / email / whatsapp.
   ============================================================ */
"use strict";

const API = {
  health: () => fetch("/api/health").then((r) => r.json()),
  queue: () => fetch("/api/queue").then((r) => r.json()),
  clients: () => fetch("/api/clients").then((r) => r.json()),
  clientDetail: (id) => fetch(`/api/clients/${encodeURIComponent(id)}`).then((r) => r.json()),
  knowledge: (id) => fetch(`/api/clients/${encodeURIComponent(id)}/knowledge`).then((r) => r.json()),
  sent: () => fetch("/api/sent").then((r) => r.json()),
  action: (channel, recordId, verb, body) =>
    fetch(`/api/drafts/${encodeURIComponent(channel)}/${encodeURIComponent(recordId)}/${verb}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : "{}",
    }).then(okJson),
  // Self-service intake (multipart): let the browser set the multipart boundary,
  // so we never set Content-Type by hand on these.
  meetingIntake: (form) => fetch("/api/meetings/intake", { method: "POST", body: form }).then(okJson),
  meetingJob: (id) => fetch(`/api/meetings/jobs/${encodeURIComponent(id)}`).then(okJson),
  meetingConfirm: (id) =>
    fetch(`/api/meetings/jobs/${encodeURIComponent(id)}/confirm`, { method: "POST" }).then(okJson),
  onboardingIntake: (form) => fetch("/api/onboarding/intake", { method: "POST", body: form }).then(okJson),
  // Per-client profile edits (multipart logo / form-encoded note).
  uploadLogo: (id, form) =>
    fetch(`/api/clients/${encodeURIComponent(id)}/logo`, { method: "POST", body: form }).then(okJson),
  addNote: (id, form) =>
    fetch(`/api/clients/${encodeURIComponent(id)}/notes`, { method: "POST", body: form }).then(okJson),
};

// Shared fetch handler: throw a Hebrew-friendly error on non-2xx, else parse JSON.
async function okJson(r) {
  if (!r.ok) {
    const detail = await r.json().catch(() => ({}));
    throw new Error(detail.detail || `שגיאת שרת (${r.status})`);
  }
  return r.json();
}

// ---- app state ----------------------------------------------------------
const state = {
  view: "team",         // team | agent | agentClient | clients | client | profile | channels | channel | queue | sent
  items: [],            // pending drafts from the API (all channels)
  queueLoaded: false,   // whether /api/queue has been fetched this session
  clients: [],          // roster + per-channel weekly progress (/api/clients)
  clientDetail: null,   // one client's cockpit (/api/clients/{id})
  currentClientId: null,
  openTopics: null,     // Set of expanded campaign topic_ids in the cockpit
  openTopicsFor: null,  // client_id the openTopics set was initialized for
  upgradePick: null,    // selected request type in the upgrade/feature-request router
  meeting: null,        // feature 2.2 meeting-intake state machine (see goMeeting)
  onboard: null,        // feature 2.3 onboarding-intake state machine (see goOnboard)
  currentAgentChannel: null, // channel id when view === "agent" (agent == channel)
  channelFilter: null,  // channel id when view === "channel"
  clientChannelFilter: null, // client_id when a channel view is drilled in from one client
  clientChannelName: null,   // that client's display name (for the title + back bar)
  knowledge: {},        // cache of fetched knowledge docs, keyed by client_id
  sent: [],             // already-sent items (/api/sent)
  viewLoading: false,   // a full-width view is fetching
  lens: "client",       // client | channel | all (queue view only)
  selectedId: null,
  editingId: null,      // record_id of the card in edit mode (one at a time), or null
  focus: false,         // Journey 2 — guided pair-focus mode
  focusDone: 0,         // items cleared in the current focus session (progress dots)
  focusIntroSeen: false,// show the focus explainer once per session
  loading: true,
};

// ---- channel + category metadata ---------------------------------------
const CHANNEL = {
  story: {
    logo: "ig", label: "סטורי · אינסטגרם", border: "ig",
    approveLabel: "אשר טיוטה", approveIcon: "check",
    okMsg: "אושר ✓", canEdit: true, canReturn: true, returnLabel: "החזרה",
  },
  email: {
    logo: "mail", label: "מייל · ניוזלטר", border: "ml",
    approveLabel: "שלח ל-Flashy", approveIcon: "send",
    okMsg: "נשלח ל-Flashy ✓", canEdit: true, canReturn: true, returnLabel: "דלג",
  },
  whatsapp: {
    logo: "wa", label: "וואטסאפ", border: "wa",
    approveLabel: "סמן כנשלח", approveIcon: "check",
    okMsg: "סומן כנשלח ✓", canEdit: false, canReturn: false, returnLabel: "",
  },
};
function channelMeta(item) { return CHANNEL[item.channel] || CHANNEL.story; }
function channelName(item) { return channelMeta(item).label.split(" · ")[0]; }

const CATEGORY_HE = {
  organic: "אורגני", promo: "מבצע", new_collection: "קולקציה חדשה",
  collab: "שיתוף פעולה", pr: "יחסי ציבור", launch: "השקה",
  event: "אירוע", update: "עדכון", engagement: "מעורבות",
};
function catLabel(c) { return CATEGORY_HE[c] || (c || ""); }

// Channel helpers keyed by channel id (not item) — for the directory views.
const CHANNEL_ORDER = ["story", "email", "whatsapp"];
function chMeta(ch) { return CHANNEL[ch] || CHANNEL.story; }
function chShort(ch) { return chMeta(ch).label.split(" · ")[0]; }

const TIER_HE = { flagship: "דגל", standard: "רגיל", light: "קליל" };
function tierLabel(t) { return TIER_HE[t] || TIER_HE.standard; }

// ---- agents (the "team") — each writer-agent maps 1:1 to a channel ------
// Home is a roster of these agents (the AI "employees"): a big portrait with
// their platform + weekly throughput beside it. Clicking one opens its desk.
const AGENTS = {
  story: {
    name: "ניב", role: "כותב הסטוריז", channel: "story", accent: "ig",
    platform: "אינסטגרם",
    portrait: "assets/niv-portrait.png",
    tagline: "חושב סיפור שבועי, לא פוסט בודד.",
    blurb: "האסטרטג של הסטוריז. כל שבוע לוקח את משימות השבוע והמדיה, ומרכיב סט סטוריז שמספר סיפור.",
  },
  email: {
    name: "דוד", role: "כותב המיילים", channel: "email", accent: "ml",
    platform: "מייל",
    portrait: "assets/david-portrait.png",
    tagline: "מוכר בלי לדחוף.",
    blurb: "כותב סדרות מייל רגועות ומשכנעות. לוקח נושא שבועי והופך אותו לקמפיין שנשמע אנושי.",
  },
  whatsapp: {
    name: "אביגיל", role: "כותבת הוואטסאפ", channel: "whatsapp", accent: "wa",
    platform: "וואטסאפ",
    portrait: "assets/avigail-portrait.png",
    tagline: "קצרה, חמה, בגובה העיניים.",
    blurb: "כותבת הודעות ברודקאסט בכמה וריאציות. את בוחרת אחת, מעתיקה, ושולחת בוואטסאפ.",
  },
};
const AGENT_ORDER = ["story", "email", "whatsapp"];

// A slim progress bar. `accent` ∈ {ig, ml, wa}; `size` ∈ {lg, sm}.
function progressBar(pct, accent = "", size = "") {
  const cls = ["pbar", accent, size].filter(Boolean).join(" ");
  return h("div", { class: cls },
    h("span", { class: "fill", style: `width:${Math.max(0, Math.min(100, pct || 0))}%` }));
}

// "already-sent" labels per terminal status.
const SENT_STATUS_HE = {
  posted: "פורסם", approved: "אושר", edited: "נערך ואושר",
  sent: "נשלח", sent_to_flashy: "נשלח ל-Flashy",
};
function sentStatusLabel(it) { return SENT_STATUS_HE[it.status] || "טופל"; }
function sentPreview(it) {
  if (it.channel === "email") return it.subject || (it.body || "").slice(0, 90);
  if (it.channel === "whatsapp") return it.broadcast_topic || ((it.variations || [])[0] || "");
  return (it.copy_text || "").slice(0, 90);
}

const AV_COLORS = ["#E8788F", "#7C9BDF", "#6FB6A6", "#C98AD9", "#E0A458", "#5FA8B0"];
function avColor(key) {
  let h = 0;
  for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AV_COLORS[h % AV_COLORS.length];
}
function avLetter(name, id) {
  const s = (name || id || "—").trim();
  return s ? s[0] : "—";
}
// Avatar element: a real logo image when we have one (falls back to the
// colored initials chip on load error), otherwise the initials chip directly.
// size is "sm" | "lg" | "xl".
function avatarEl(name, id, logoUrl, size = "lg") {
  const initials = () =>
    h("span", { class: "av " + size, style: `background:${avColor(id || name)}` }, avLetter(name, id));
  if (!logoUrl) return initials();
  return h("img", {
    class: "av-logo " + size, src: logoUrl, alt: name || "", loading: "lazy",
    onerror: (e) => e.target.replaceWith(initials()),
  });
}

// ---- small DOM helpers --------------------------------------------------
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "html") node.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}
function logoSvg(which, cls = "logo") {
  if (which === "mail") {
    return h("span", { class: "appicon mail" + (cls.includes("sm") ? " sm" : ""), html:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>' });
  }
  return h("span", { class: "logo-wrap", html: `<svg class="${cls}"><use href="#${which}"/></svg>` }).firstChild;
}
function icon(path) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
}
const ICONS = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  // RTL: "back / return" points right (mirror of the LTR reply arrow).
  back: '<polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4H20"/>',
  warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  skip: '<polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  // collapsed accordion caret — points down; rotates up via CSS when open.
  chev: '<polyline points="6 9 12 15 18 9"/>',
};

function timeAgo(iso) {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (mins < 1) return "עכשיו";
  if (mins < 60) return `לפני ${mins} דק׳`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `לפני ${hrs}ש׳`;
  const days = Math.round(hrs / 24);
  if (days === 1) return "אתמול";
  return `לפני ${days} ימים`;
}

function hasMedia(item) {
  const m = item.media || {};
  return Boolean(m.asset_id || m.drive_url || m.file_name);
}
function storyMissingMedia(item) {
  return item.channel === "story" && !hasMedia(item);
}

// ---- clipboard (whatsapp copy) -----------------------------------------
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to legacy path */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

// ---- data load ----------------------------------------------------------
async function init() {
  try {
    const health = await API.health();
    const pill = document.getElementById("mode-pill");
    if (health.mode === "demo") {
      // A quiet info badge that explains itself on click (not just on hover):
      // demo mode is practice on sample data; it disappears in the live system.
      pill.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>' +
        '<span>מצב הדגמה</span>';
      const explain = "מצב הדגמה: נתוני דוגמה לתרגול. שום דבר לא נשלח ולא נשמר. במערכת האמיתית הסימון נעלם והכול עובד על הלקוחות שלך.";
      pill.title = explain;
      pill.style.cursor = "pointer";
      pill.setAttribute("role", "button");
      pill.setAttribute("tabindex", "0");
      pill.addEventListener("click", () => toast(explain));
      pill.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toast(explain); }
      });
      pill.hidden = false;
    }
  } catch { /* health is best-effort */ }
  goTeam(); // the team gallery is home
}

async function loadQueue() {
  state.loading = true;
  renderQueue();
  try {
    const data = await API.queue();
    state.items = data.items || [];
    state.queueLoaded = true;
    state.loading = false;
    // keep selection if still present, else select first visible
    if (!visibleItems().some((i) => i.record_id === state.selectedId)) {
      const vis = visibleItems();
      state.selectedId = vis.length ? vis[0].record_id : null;
    }
  } catch (err) {
    state.loading = false;
    state.items = [];
    toast(err.message || "טעינת התור נכשלה", { error: true });
  }
  renderAll();
}

async function ensureQueue() {
  if (state.queueLoaded) { state.loading = false; return; }
  await loadQueue();
}

// ============================================================
// View router — sidebar nav + topbar chrome + which surface shows
// ============================================================
function wireNav() {
  document.querySelectorAll(".nav-item[data-view]").forEach((el) => {
    el.addEventListener("click", (e) => { e.preventDefault(); navTo(el.dataset.view); });
  });
}

// Brand logo -> home; topbar legend icons -> open that channel. Both are
// keyboard-operable (Enter / Space) for parity with the sidebar nav.
function wireChrome() {
  const brand = document.getElementById("brand");
  if (brand) {
    const home = () => { if (state.focus) exitFocus(); goTeam(); };
    brand.addEventListener("click", home);
    brand.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); home(); }
    });
  }
  document.querySelectorAll(".legend-it[data-ch]").forEach((el) => {
    const open = () => { if (state.focus) exitFocus(); openChannel(el.dataset.ch); };
    el.addEventListener("click", open);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
  });
}
function navTo(view) {
  if (state.focus) exitFocus();
  if (view === "team") return goTeam();
  if (view === "clients") return goClients();
  if (view === "channels") return goChannels();
  if (view === "queue") return goQueue();
  if (view === "sent") return goSent();
  if (view === "meeting") return goMeeting();
  if (view === "onboard") return goOnboard();
  if (view === "upgrade") return goUpgrade();
  if (view === "settings") return toast("ההגדרות יתווספו בהמשך");
}

function showSplit(on) {
  const split = document.getElementById("split");
  const view = document.getElementById("view");
  if (split) split.hidden = !on;
  if (view) view.hidden = on;
}

// Sub-views light up their parent nav entry.
function setActiveNav(view) {
  const parent = (view === "client" || view === "profile") ? "clients"
    : view === "channel" ? "channels"
    : (view === "agent" || view === "agentClient") ? "team"
    : view;
  document.querySelectorAll(".nav-item[data-view]").forEach((el) => {
    const on = el.dataset.view === parent;
    el.classList.toggle("active", on);
    if (on) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
}

function renderChrome() {
  setActiveNav(state.view);
  const title = document.getElementById("view-title");
  if (title) {
    if (state.view === "client" || state.view === "profile") title.textContent = state.clientDetail?.client?.client_name || "לקוחה";
    else if (state.view === "channel" && state.clientChannelFilter) title.textContent = `${state.clientChannelName || "לקוחה"} · ${chShort(state.channelFilter)}`;
    else if (state.view === "channel") title.textContent = `${chShort(state.channelFilter)} · לאישור`;
    else if (state.view === "agent") title.textContent = AGENTS[state.currentAgentChannel]?.name || "סוכן";
    else if (state.view === "agentClient") title.textContent = agentClientName() || AGENTS[state.currentAgentChannel]?.name || "לקוחה";
    else title.textContent = ({ team: "הצוות", clients: "לקוחות", channels: "ערוצים", queue: "תור אישורים", sent: "כבר נשלח", meeting: "הזנת פגישה", onboard: "אונבורדינג ללקוח", upgrade: "שדרוג ובקשת פיצ'ר" })[state.view] || "";
  }
  const qt = document.getElementById("queue-tools");
  if (qt) qt.hidden = state.view !== "queue"; // lens + focus belong to the flat queue
  const badge = document.getElementById("queue-badge");
  if (badge) badge.hidden = !(state.view === "queue" || state.view === "channel");
}

// ---- view loaders -------------------------------------------------------
async function goClients() {
  state.view = "clients";
  showSplit(false);
  renderChrome();
  state.viewLoading = true;
  renderClientsView();
  try {
    const data = await API.clients();
    state.clients = data.clients || [];
  } catch (err) {
    state.clients = [];
    toast(err.message || "טעינת הלקוחות נכשלה", { error: true });
  }
  state.viewLoading = false;
  renderClientsView();
}

async function openClient(id) {
  state.view = "client";
  state.currentClientId = id;
  showSplit(false);
  state.viewLoading = true;
  state.clientDetail = null;
  renderChrome();
  renderClientDetail();
  await reloadClientDetail();
  state.viewLoading = false;
  renderChrome();
  renderClientDetail();
}

async function reloadClientDetail() {
  try {
    state.clientDetail = await API.clientDetail(state.currentClientId);
  } catch (err) {
    toast(err.message || "טעינת הלקוחה נכשלה", { error: true });
  }
}

async function goChannels() {
  state.view = "channels";
  showSplit(false);
  renderChrome();
  state.viewLoading = true;
  renderChannelsView();
  try {
    const [c, q] = await Promise.all([API.clients(), API.queue()]);
    state.clients = c.clients || [];
    state.items = q.items || [];
    state.queueLoaded = true;
  } catch (err) {
    toast(err.message || "טעינת הערוצים נכשלה", { error: true });
  }
  state.viewLoading = false;
  renderChannelsView();
}

async function openChannel(ch) {
  state.view = "channel";
  state.channelFilter = ch;
  state.clientChannelFilter = null;   // a plain channel view spans all clients
  state.clientChannelName = null;
  showSplit(true);
  renderChrome();
  await ensureQueue();
  if (!visibleItems().some((i) => i.record_id === state.selectedId)) {
    state.selectedId = visibleItems()[0]?.record_id || null;
  }
  renderBadge();
  renderQueue();
  renderApproval();
}

// Drill into ONE client's drafts for ONE channel — reached from a channel tile
// on the profile or a channel pill/draft-row in the cockpit. Reuses the full
// queue + approval split, pinned to this client+channel pair. An optional
// selectId opens straight onto a specific draft (e.g. a cockpit draft row).
async function openClientChannel(clientId, ch, name, selectId) {
  state.view = "channel";
  state.channelFilter = ch;
  state.clientChannelFilter = clientId;
  state.clientChannelName = name || clientId;
  state.selectedId = selectId || null;
  showSplit(true);
  renderChrome();
  await ensureQueue();
  if (!visibleItems().some((i) => i.record_id === state.selectedId)) {
    state.selectedId = visibleItems()[0]?.record_id || null;
  }
  renderBadge();
  renderQueue();
  renderApproval();
}

async function goQueue() {
  state.view = "queue";
  state.channelFilter = null;
  state.clientChannelFilter = null;
  state.clientChannelName = null;
  showSplit(true);
  renderChrome();
  await ensureQueue();
  if (!visibleItems().some((i) => i.record_id === state.selectedId)) {
    state.selectedId = visibleItems()[0]?.record_id || null;
  }
  renderBadge();
  renderQueue();
  renderApproval();
}

async function goSent() {
  state.view = "sent";
  showSplit(false);
  renderChrome();
  state.viewLoading = true;
  renderSentView();
  await reloadSent();
  state.viewLoading = false;
  renderSentView();
}

async function reloadSent() {
  try {
    const data = await API.sent();
    state.sent = data.items || [];
  } catch (err) {
    state.sent = [];
    toast(err.message || "טעינת הנשלחים נכשלה", { error: true });
  }
}

// ---- grouping by lens ---------------------------------------------------
// The queue + channel views draw from the pending pool; channel view filters it.
function visibleItems() {
  if (state.view === "channel" && state.channelFilter) {
    let items = state.items.filter((i) => i.channel === state.channelFilter);
    // When drilled in from one client's profile/cockpit, also pin to that client.
    if (state.clientChannelFilter) {
      items = items.filter((i) => (i.client_id || i.client_name) === state.clientChannelFilter);
    }
    return items;
  }
  return state.items;
}
function orderedItems() {
  const groups = groupedItems();
  return groups.flatMap((g) => g.items);
}
function groupedItems() {
  const items = visibleItems().slice();
  if (state.lens === "all" || state.view === "channel") {
    return [{ key: "all", head: null, items }];
  }
  const keyOf = state.lens === "channel"
    ? (i) => i.channel || "story"
    : (i) => i.client_id || i.client_name || "—";
  const order = [];
  const map = new Map();
  for (const i of items) {
    const k = keyOf(i);
    if (!map.has(k)) { map.set(k, []); order.push(k); }
    map.get(k).push(i);
  }
  return order.map((k) => ({ key: k, head: map.get(k)[0], items: map.get(k) }));
}

// ---- render: dispatch by view ------------------------------------------
function renderAll() {
  if (state.focus) { renderFocus(); return; }
  renderChrome();
  renderView();
}

function renderView() {
  switch (state.view) {
    case "team": renderTeamView(); break;
    case "agent": renderAgentDetail(); break;
    case "agentClient": renderAgentClient(); break;
    case "clients": renderClientsView(); break;
    case "client": renderClientDetail(); break;
    case "profile": renderProfileView(); break;
    case "channels": renderChannelsView(); break;
    case "sent": renderSentView(); break;
    case "meeting": renderMeetingView(); break;
    case "onboard": renderOnboardView(); break;
    case "upgrade": renderUpgradeView(); break;
    case "channel":
    case "queue":
    default:
      renderBadge();
      renderQueue();
      renderApproval();
      break;
  }
}

function renderBadge() {
  const badge = document.getElementById("queue-badge");
  if (!badge) return;
  const n = visibleItems().length;
  badge.textContent = state.loading ? "…" : (n === 0 ? "הכול נקי" : `${n} לאישור`);
}

function renderQueue() {
  const root = document.getElementById("queue");
  if (!root) return;
  root.replaceChildren();

  if (state.loading) {
    root.append(skeleton());
    return;
  }
  // Drilled in from a client — offer a clear way back to that client's profile.
  if (state.clientChannelFilter) root.append(clientChannelBackBar());

  const items = visibleItems();
  if (items.length === 0) {
    root.append(emptyState());
    return;
  }

  const flat = state.lens === "all";
  for (const group of groupedItems()) {
    if (group.head && !flat) root.append(groupHead(group));
    for (const item of group.items) root.append(draftRow(item));
  }
}

function groupHead(group) {
  if (state.lens === "channel") {
    const meta = channelMeta(group.head);
    return h("div", { class: "group-head" },
      logoSvg(meta.logo, "logo sm"),
      `${channelName(group.head)} · ${group.items.length} פריטים`);
  }
  const head = group.head;
  const av = h("span", { class: "av sm", style: `background:${avColor(head.client_id || head.client_name)}` },
    avLetter(head.client_name, head.client_id));
  return h("div", { class: "group-head" }, av, `${head.client_name || "—"} · ${group.items.length} פריטים`);
}

// When a channel view is pinned to one client, a sticky bar at the top of the
// queue names the context and returns to that client's profile (back -> right).
function clientChannelBackBar() {
  return h("button", {
    class: "cc-backbar", type: "button",
    onclick: () => openProfile(state.clientChannelFilter),
    html: icon(ICONS.back)
      + `<span class="cc-backbar-tx">${state.clientChannelName || "הלקוחה"} · ${chShort(state.channelFilter)}</span>`,
  });
}

function rowPreview(item) {
  if (item.channel === "email") return item.subject || (item.body || "").slice(0, 90);
  if (item.channel === "whatsapp") return item.broadcast_topic || ((item.variations || [])[0] || "");
  return (item.copy_text || "").slice(0, 90);
}

function draftRow(item) {
  const meta = channelMeta(item);
  const missing = storyMissingMedia(item);
  const row = h("div", {
    class: "row" + (item.record_id === state.selectedId ? " sel" : ""),
    role: "button", tabindex: "0",
    onclick: () => select(item.record_id),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(item.record_id); } },
  },
    logoSvg(meta.logo),
    h("div", { class: "body" },
      h("div", { class: "top" },
        h("span", { class: "name" }, channelName(item)),
        item.topic_category && h("span", { class: "chip " + item.topic_category }, catLabel(item.topic_category)),
        missing && h("span", { class: "warn-dot", title: "חסרה מדיה" }),
      ),
      h("div", { class: "prev" }, rowPreview(item)),
    ),
    h("span", { class: "time" }, timeAgo(item.created_at)),
  );
  return row;
}

// ---- render: approval pane ---------------------------------------------
function select(recordId) {
  state.selectedId = recordId;
  state.editingId = null;
  renderQueue();
  renderApproval();
}

function currentItem() {
  return state.items.find((i) => i.record_id === state.selectedId) || null;
}

function isEditing(item) {
  return Boolean(item) && state.editingId === item.record_id;
}

function renderApproval() {
  const root = document.getElementById("approval");
  root.replaceChildren();
  const item = currentItem();
  if (!item) {
    root.append(h("div", { class: "pane-empty" },
      h("div", {},
        h("div", { class: "big" }, state.items.length ? "בחרי פריט מהתור" : "אין מה לאשר כרגע"),
        h("div", {}, state.items.length ? "לחיצה על שורה פותחת את מסך האישור." : "כל מה שהמנוע הכין כבר עבר."),
      )));
    return;
  }

  const meta = channelMeta(item);

  const head = h("div", { class: "pane-head" },
    h("span", { class: "av", style: `background:${avColor(item.client_id || item.client_name)}` },
      avLetter(item.client_name, item.client_id)),
    h("span", { class: "name" }, item.client_name || "—"),
    item.topic_category && h("span", { class: "chip " + item.topic_category }, catLabel(item.topic_category)),
    logoSvg(meta.logo),
  );

  const content = channelContent(item);
  const actions = channelActions(item);

  root.append(head, h("div", { class: "card " + meta.border }, ...content, actions));

  if (isEditing(item)) {
    const ta = document.getElementById("copy-edit");
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
}

// ---- channel-specific content ------------------------------------------
function channelContent(item) {
  if (item.channel === "email") return emailContent(item);
  if (item.channel === "whatsapp") return whatsappContent(item);
  return storyContent(item);
}

function sourceNode(item) {
  return item.topic_name
    ? h("div", { class: "source" }, "מתוך הנושא:", h("span", { class: "topic" }, item.topic_name))
    : null;
}
function voiceNode(item) {
  return item.strategic_rationale
    ? h("div", { class: "voice" },
        h("div", { class: "lbl" }, "למה הסטורי הזה"),
        h("div", { class: "val" }, item.strategic_rationale))
    : null;
}

function storyContent(item) {
  const missing = storyMissingMedia(item);
  let mediaNode = null;
  if (missing) {
    const folder = item.drive_folder_url || "";
    mediaNode = h("div", { class: "media-missing" },
      h("span", { html: icon(ICONS.warn) }).firstChild,
      h("div", { class: "mm-body" },
        h("div", { class: "mm-text" }, "אין עדיין מדיה מצורפת לטיוטה — אפשר לאשר את הטקסט, והמדיה נבחרת ב-Drive."),
        folder && h("a", { class: "mm-drive", href: folder, target: "_blank", rel: "noopener" }, "פתח תיקיית Drive ↗")),
    );
  } else if (hasMedia(item)) {
    const m = item.media || {};
    mediaNode = h("div", { class: "media" },
      h("div", { class: "ph" },
        h("div", { class: "fname" }, m.file_name || "מדיה מצורפת"),
        m.description && h("div", { class: "desc" }, m.description)),
      (m.media_type || m.mood) && h("div", { class: "meta" },
        m.media_type && h("span", { class: "type" }, m.media_type),
        m.mood && h("span", {}, "· " + m.mood),
        m.drive_url && h("a", { href: m.drive_url, target: "_blank", rel: "noopener", style: "margin-inline-start:auto;color:var(--ml);font-weight:600" }, "פתח ב-Drive")),
    );
  }

  const copyNode = isEditing(item)
    ? h("textarea", { class: "copy-edit", id: "copy-edit" }, item.copy_text || "")
    : h("div", { class: "copy" }, item.copy_text || "");

  const tags = [...(item.hashtags || []), ...(item.mentions || [])];
  const tagsNode = tags.length
    ? h("div", { class: "tags" }, ...tags.map((t) => h("span", { class: "tag" }, t)))
    : null;

  return [mediaNode, copyNode, tagsNode, voiceNode(item), sourceNode(item)];
}

function emailContent(item) {
  const campaignNode = item.campaign_name
    ? h("div", { class: "email-campaign" }, "קמפיין: " + item.campaign_name)
    : null;
  const subjectNode = h("div", { class: "email-subject" }, item.subject || "(ללא נושא)");
  const bodyNode = isEditing(item)
    ? h("textarea", { class: "copy-edit", id: "copy-edit" }, item.body || "")
    : h("div", { class: "email-body" }, item.body || "");
  return [campaignNode, subjectNode, bodyNode, sourceNode(item)];
}

function whatsappContent(item) {
  const variations = item.variations || [];
  const copied = item.status === "copied";
  const topicNode = h("div", { class: "wa-topic" }, item.broadcast_topic || "ברודקאסט");
  const subNode = h("div", { class: "wa-sub" },
    `${variations.length} וריאציות · בחרי אחת, העתיקי, והדביקי בוואטסאפ`);

  const varNodes = variations.map((text, idx) =>
    h("div", { class: "wa-var" + (copied ? " copied" : "") },
      h("div", { class: "txt" },
        h("div", { class: "num" }, `וריאציה ${idx + 1}`),
        text),
      h("button", {
        class: "copy-btn", html: icon(ICONS.copy) + "<span>העתק</span>",
        onclick: () => copyVariation(item, text),
      }),
    ));

  return [topicNode, subNode, h("div", { class: "wa-variations" }, ...varNodes)];
}

// ---- channel-specific actions ------------------------------------------
function channelActions(item) {
  if (item.channel === "whatsapp") return whatsappActions(item);
  return isEditing(item) ? editActions(item) : readActions(item);
}

function readActions(item) {
  const meta = channelMeta(item);
  return h("div", { class: "actions" },
    h("button", {
      class: "btn btn-primary",
      html: icon(ICONS[meta.approveIcon]) + `<span>${meta.approveLabel}</span>`,
      onclick: () => sendOrApprove(item),
    }),
    meta.canEdit && h("button", {
      class: "btn btn-ghost", html: icon(ICONS.edit) + "<span>עריכה</span>",
      onclick: () => { state.editingId = item.record_id; rerender(); },
    }),
    meta.canReturn && h("button", {
      class: "btn btn-danger return", html: icon(item.channel === "email" ? ICONS.skip : ICONS.back) + `<span>${meta.returnLabel}</span>`,
      onclick: () => openReturn(item),
    }),
  );
}

function editActions(item) {
  // Save only — persists the edited text and returns to read mode. Sending is a
  // separate, explicit step (story = approve, email = send-with-confirm).
  return h("div", { class: "actions" },
    h("button", {
      class: "btn btn-primary",
      html: icon(ICONS.check) + "<span>שמירה</span>",
      onclick: () => saveOnly(item),
    }),
    h("button", {
      class: "btn btn-ghost", html: "<span>ביטול עריכה</span>",
      onclick: () => { state.editingId = null; rerender(); },
    }),
  );
}

function whatsappActions(item) {
  const copied = item.status === "copied";
  return h("div", { class: "actions" },
    h("button", {
      class: "btn " + (copied ? "btn-primary" : "btn-ghost"),
      html: icon(ICONS.check) + "<span>סמן כנשלח</span>",
      onclick: () => approve(item),
    }),
    h("span", { class: "wa-hint" },
      copied ? "הועתק — אפשר לסמן כנשלח אחרי ההדבקה" : "העתיקי וריאציה לפני הסימון כנשלח"),
  );
}

// ---- actions ------------------------------------------------------------
function nextSelectionAfter(removedId) {
  const order = orderedItems().map((i) => i.record_id);
  const idx = order.indexOf(removedId);
  const rest = order.filter((id) => id !== removedId);
  if (rest.length === 0) return null;
  return rest[Math.min(idx, rest.length - 1)];
}

function removeLocally(recordId) {
  const next = nextSelectionAfter(recordId);
  state.items = state.items.filter((i) => i.record_id !== recordId);
  state.selectedId = next;
  state.editingId = null;
  if (state.focus) state.focusDone += 1;
  renderAll();
}

// Settle an approve/edit/return: toast, then refresh the surface it happened on.
// Queue/channel/focus drop the row locally; client/sent refetch their own data.
async function settle(item, okMsg, undo) {
  toast(okMsg, undo ? { undo } : {});
  if (state.view === "client") {
    state.editingId = null;
    state.queueLoaded = false; // the shared pending pool changed
    await reloadClientDetail();
    renderChrome();
    renderClientDetail();
  } else if (state.view === "sent") {
    state.editingId = null;
    state.queueLoaded = false;
    await reloadSent();
    renderSentView();
  } else if (state.view === "agent") {
    state.editingId = null;
    state.queueLoaded = false; // the shared pending pool changed
    await reloadAgent();
    renderChrome();
    renderAgentDetail();
  } else if (state.view === "agentClient") {
    state.editingId = null;
    state.queueLoaded = false; // the shared pending pool changed
    await reloadAgent();
    renderChrome();
    renderAgentClient();
  } else {
    removeLocally(item.record_id);
  }
}

async function approve(item) {
  const meta = channelMeta(item);
  try {
    await API.action(item.channel, item.record_id, "approve");
    await settle(item, meta.okMsg, { channel: item.channel, id: item.record_id });
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// Save edited text only — the draft stays pending, nothing is sent. Returns to
// read mode showing the saved text; the human then sends/approves explicitly.
async function saveOnly(item) {
  const ta = document.getElementById("copy-edit");
  const newText = ta ? ta.value : "";
  try {
    await API.action(item.channel, item.record_id, "save", { text: newText });
    if (item.channel === "email") item.body = newText;
    else item.copy_text = newText;        // story
    state.editingId = null;
    toast("נשמר ✓");
    rerender();
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// The send/approve fork: email is the one irreversible external action, so it
// goes through a confirm. Story approve + whatsapp mark-sent are direct.
function sendOrApprove(item) {
  if (item.channel === "email") openSendConfirm(item);
  else approve(item);
}

async function copyVariation(item, text) {
  const ok = await copyToClipboard(text);
  if (!ok) {
    toast("ההעתקה נכשלה — סמני והעתיקי ידנית", { error: true });
    return;
  }
  try {
    if (item.status !== "copied") {
      await API.action(item.channel, item.record_id, "copy");
      item.status = "copied"; // mutate in place (queue pool or client cockpit)
      rerender();
    }
    toast("ההודעה הועתקה ✓");
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// ReturnDialog (story = "החזרה", email = "דלג")
let returnTarget = null;
function openReturn(item) {
  returnTarget = item;
  const overlay = document.getElementById("return-overlay");
  const ta = document.getElementById("return-reason");
  const isEmail = item.channel === "email";
  document.getElementById("return-title").textContent = isEmail ? "דילוג על המייל" : "החזרה לכתיבה מחדש";
  document.querySelector("#return-overlay .dialog-sub").textContent = isEmail
    ? "המייל לא יישלח. אפשר להוסיף סיבה (לא חובה)."
    : "מה לתקן? המנוע יכתוב שוב לפי מה שתכתבי כאן.";
  document.getElementById("return-confirm").textContent = isEmail ? "דלג על המייל" : "החזר לכתיבה מחדש";
  ta.value = "";
  overlay.hidden = false;
  setTimeout(() => ta.focus(), 0);
}
function closeReturn() {
  document.getElementById("return-overlay").hidden = true;
  returnTarget = null;
}
async function confirmReturn() {
  const reason = document.getElementById("return-reason").value.trim();
  const item = returnTarget;
  if (!item) return;
  const okMsg = item.channel === "email" ? "דולג ✓" : "הוחזר למנוע ✓";
  try {
    await API.action(item.channel, item.record_id, "return", { reason });
    closeReturn();
    await settle(item, okMsg, { channel: item.channel, id: item.record_id });
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// ---- SendConfirm (irreversible email send) -----------------------------
// Sending an email to Flashy is terminal, so it is gated behind a confirm.
let sendTarget = null;
function openSendConfirm(item) {
  sendTarget = item;
  document.getElementById("confirm-overlay").hidden = false;
  setTimeout(() => document.getElementById("confirm-ok").focus(), 0);
}
function closeSendConfirm() {
  document.getElementById("confirm-overlay").hidden = true;
  sendTarget = null;
}
async function confirmSend() {
  const item = sendTarget;
  closeSendConfirm();
  if (item) await approve(item);
}
function anyDialogOpen() {
  return !document.getElementById("return-overlay").hidden ||
    !document.getElementById("confirm-overlay").hidden;
}

// ---- focus mode (Journey 2 — guided pair flow) -------------------------
// Re-render the active surface after an edit/status toggle.
function rerender() {
  if (state.focus) renderFocus();
  else if (state.view === "client") renderClientDetail();
  else if (state.view === "agent") renderAgentDetail();
  else if (state.view === "agentClient") renderAgentClient();
  else if (state.view === "sent") renderSentView();
  else renderApproval();
}

function wireFocus() {
  const btn = document.getElementById("focus-btn");
  if (btn) btn.addEventListener("click", () => (state.focus ? exitFocus() : enterFocus()));
}
function updateFocusBtn() {
  const btn = document.getElementById("focus-btn");
  if (!btn) return;
  btn.classList.toggle("on", state.focus);
  btn.setAttribute("aria-pressed", state.focus ? "true" : "false");
}

function enterFocus() {
  if (state.loading) return;
  if (visibleItems().length === 0) { toast("הכול נקי — אין מה לאשר"); return; }
  state.focus = true;
  state.focusDone = 0;
  state.editingId = null;
  document.getElementById("focus-screen").hidden = false;
  document.body.classList.add("focus-on");
  updateFocusBtn();
  if (!state.focusIntroSeen) renderFocusIntro();
  else renderFocus();
}
function exitFocus() {
  state.focus = false;
  state.editingId = null;
  document.getElementById("focus-screen").hidden = true;
  document.body.classList.remove("focus-on");
  updateFocusBtn();
  if (!state.items.some((i) => i.record_id === state.selectedId)) {
    state.selectedId = state.items.length ? orderedItems()[0].record_id : null;
  }
  renderBadge();
  renderQueue();
  renderApproval();
}

function renderFocus() {
  const root = document.getElementById("focus-screen");
  root.replaceChildren();

  const order = orderedItems();
  const remaining = order.length;
  const total = state.focusDone + remaining;

  const bar = h("div", { class: "focus-bar" },
    h("div", { class: "focus-meta" },
      h("span", { class: "focus-title" }, "מצב פוקוס"),
      h("span", { class: "focus-count" }, remaining ? `נשארו ${remaining} לאישור` : "התור נקי")),
    focusProgress(total, state.focusDone),
    h("button", {
      class: "focus-exit", html: icon(ICONS.close) + "<span>צא ממצב פוקוס</span>",
      onclick: () => exitFocus(),
    }),
  );

  let stage;
  if (remaining === 0) {
    stage = focusFinish();
  } else {
    const pair = order.slice(0, 2);
    stage = h("div", { class: "focus-pair" + (pair.length === 1 ? " single" : "") },
      ...pair.map((it) => focusCard(it)));
  }
  root.append(bar, h("div", { class: "focus-stage" }, stage));

  if (state.editingId) {
    const ta = document.getElementById("copy-edit");
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
}

// Per-item progress: dots for small queues, a slim bar for large ones.
function focusProgress(total, done) {
  if (total > 0 && total <= 12) return focusDots(total, done);
  const pct = total ? Math.round((done / total) * 100) : 0;
  return h("div", { class: "focus-pbar", "aria-hidden": "true" },
    h("span", { class: "fill", style: `width:${pct}%` }));
}
function focusDots(total, done) {
  const dots = [];
  for (let i = 0; i < total; i++) {
    let cls = "dot";
    if (i < done) cls += " done";
    else if (i < done + 2) cls += " cur";
    dots.push(h("span", { class: cls }));
  }
  return h("div", { class: "focus-dots", "aria-hidden": "true" }, ...dots);
}

// One focus card = the same approval moment, just a standalone layout.
function focusCard(item) {
  const meta = channelMeta(item);
  const head = h("div", { class: "focus-card-head" },
    h("span", { class: "av", style: `background:${avColor(item.client_id || item.client_name)}` },
      avLetter(item.client_name, item.client_id)),
    h("div", { class: "who" },
      h("span", { class: "name" }, item.client_name || "—"),
      item.topic_category && h("span", { class: "chip " + item.topic_category }, catLabel(item.topic_category))),
    logoSvg(meta.logo),
  );
  const content = channelContent(item);
  const actions = channelActions(item);
  return h("div", { class: "focus-card card " + meta.border },
    head, h("div", { class: "focus-card-body" }, ...content), actions);
}

function focusFinish() {
  return h("div", { class: "focus-finish" },
    h("div", { class: "fx-emoji" }, "✨"),
    h("div", { class: "fx-big" }, "סיימת להיום"),
    h("div", { class: "fx-small" }, "התור נקי. כל מה שהמנוע הכין כבר עבר."),
    h("button", { class: "btn btn-ghost", onclick: () => exitFocus() }, "חזרה לרשימה"),
  );
}

// One-time explainer so "מצב פוקוס" is self-evident the first time.
function renderFocusIntro() {
  const root = document.getElementById("focus-screen");
  root.replaceChildren();
  const n = visibleItems().length;
  const card = h("div", { class: "focus-intro" },
    h("div", { class: "fi-emoji" }, "🎯"),
    h("h2", { class: "fi-title" }, "מצב פוקוס"),
    h("p", { class: "fi-lead" },
      `${n} ${n === 1 ? "טיוטה ממתינה" : "טיוטות ממתינות"} לאישור. נעבור עליהן אחת-אחת, במסך נקי בלי הסחות.`),
    h("div", { class: "fi-steps" },
      fiStep("1", "רואים טיוטה אחת (או זוג) במסך מלא"),
      fiStep("2", "מאשרים, עורכים, או מחזירים למנוע"),
      fiStep("3", "עוברים אוטומטית לבאה — עד שהתור נקי")),
    h("div", { class: "fi-keys" },
      h("kbd", {}, "A"), " אישור · ", h("kbd", {}, "E"), " עריכה · ",
      h("kbd", {}, "R"), " החזרה · ", h("kbd", {}, "Esc"), " יציאה"),
    h("div", { class: "fi-actions" },
      h("button", { class: "btn btn-primary",
        onclick: () => { state.focusIntroSeen = true; renderFocus(); } }, "בואו נתחיל"),
      h("button", { class: "btn btn-ghost", onclick: () => exitFocus() }, "אולי אחר כך")),
  );
  root.append(h("div", { class: "focus-stage" }, card));
}
function fiStep(num, text) {
  return h("div", { class: "fi-step" },
    h("span", { class: "fi-num" }, num),
    h("span", {}, text));
}

// ============================================================
// View: Team gallery (home) — the AI agents as the "employees"
// Each writer-agent == one channel. The card shows weekly throughput
// (done/quota) + how many drafts are waiting for a human right now.
// ============================================================
async function goTeam() {
  state.view = "team";
  showSplit(false);
  renderChrome();
  state.viewLoading = true;
  renderTeamView();
  try {
    const [c, q] = await Promise.all([API.clients(), API.queue()]);
    state.clients = c.clients || [];
    state.items = q.items || [];
    state.queueLoaded = true;
  } catch (err) {
    toast(err.message || "טעינת הצוות נכשלה", { error: true });
  }
  state.viewLoading = false;
  renderTeamView();
}

function renderTeamView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view team-view";
  root.replaceChildren();
  root.append(viewHead("הצוות שלך",
    "שלושת הכותבים של הצוות — כל אחד על הפלטפורמה שלו. לחיצה על סוכן פותחת מה הוא עושה ובמי הוא מטפל."));

  if (state.viewLoading) { root.append(listSkeleton(3)); return; }

  const cast = h("div", { class: "team-cast" });
  for (const ch of AGENT_ORDER) cast.append(castMember(ch));
  root.append(cast);
}

// Home is a living cast of circles — no cards, no numbers. Just who each
// agent is and which platform they own. The work itself lives one click in.
function castMember(ch) {
  const ag = AGENTS[ch];
  const meta = chMeta(ag.channel);
  return h("div", {
    class: "cast-member " + ag.accent, role: "button", tabindex: "0",
    onclick: () => openAgent(ch),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openAgent(ch); } },
  },
    h("div", { class: "cast-orb" }, agentAvatar(ag, "cast")),
    h("div", { class: "cast-name" }, ag.name),
    h("div", { class: "cast-role" }, ag.role),
    h("span", { class: "plat-chip " + ag.accent }, logoSvg(meta.logo, "logo sm"), ag.platform),
  );
}

// A circular portrait. The monogram sits underneath; the <img> covers it,
// and removes itself on error so the monogram shows through as a fallback.
function agentAvatar(ag, size = "") {
  const wrap = h("span", { class: ("agent-av " + ag.accent + " " + size).trim() },
    h("span", { class: "agent-av-mono" }, (ag.name || "—")[0]));
  const img = h("img", {
    onerror: function () { this.remove(); },
    class: "agent-av-img", src: ag.portrait, alt: ag.name, loading: "lazy",
  });
  wrap.append(img);
  return wrap;
}

// Which clients this agent actually works on this week, from real items:
// pending (to approve) + done (already passed). Pending-heavy clients first.
function agentClients(ch) {
  const order = [];
  const map = new Map();
  const keyOf = (i) => i.client_id || i.client_name || "—";
  const bump = (i, kind) => {
    const k = keyOf(i);
    if (!map.has(k)) { map.set(k, { key: k, id: i.client_id || null, name: i.client_name || "—", pending: 0, done: 0 }); order.push(k); }
    map.get(k)[kind] += 1;
  };
  for (const i of state.items) if (i.channel === ch) bump(i, "pending");
  for (const i of state.sent) if (i.channel === ch) bump(i, "done");
  const list = order.map((k) => map.get(k));
  list.sort((a, b) => (b.pending - a.pending) || (b.done - a.done) || a.name.localeCompare(b.name, "he"));
  return list;
}

function agentClientName() {
  const cid = state.currentClientId;
  const c = state.clients.find((x) => x.client_id === cid);
  if (c) return c.client_name;
  const it = [...state.items, ...state.sent].find((i) => (i.client_id || i.client_name) === cid);
  return it ? (it.client_name || "") : "";
}

// ============================================================
// View: Agent detail — who the agent is + the clients they handle.
// The work is per-client, so this view is a client picker.
// ============================================================
async function openAgent(ch) {
  if (!AGENTS[ch]) return;
  state.view = "agent";
  state.currentAgentChannel = ch;
  showSplit(false);
  state.viewLoading = true;
  renderChrome();
  renderAgentDetail();
  await reloadAgent();
  state.viewLoading = false;
  renderChrome();
  renderAgentDetail();
}

async function reloadAgent() {
  try {
    const [c, q, s] = await Promise.all([API.clients(), API.queue(), API.sent()]);
    state.clients = c.clients || [];
    state.items = q.items || [];
    state.sent = s.items || [];
    state.queueLoaded = true;
  } catch (err) {
    toast(err.message || "טעינת הסוכן נכשלה", { error: true });
  }
}

function renderAgentDetail() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view agent-detail";
  root.replaceChildren();
  root.append(h("button", {
    class: "back-btn", onclick: () => goTeam(),
    html: icon(ICONS.back) + "<span>כל הצוות</span>",
  }));

  const ch = state.currentAgentChannel;
  const ag = AGENTS[ch];
  if (!ag) { root.append(emptyBox("🤖", "סוכן לא ידוע", "")); return; }
  if (state.viewLoading) { root.append(detailSkeleton()); return; }

  const meta = chMeta(ag.channel);
  const clients = agentClients(ch);

  // who the agent is + exactly what they do
  root.append(h("div", { class: "ad-head" },
    agentAvatar(ag, "xl"),
    h("div", { class: "ad-id" },
      h("h2", {}, ag.name),
      h("div", { class: "ad-role" },
        h("span", { class: "plat-chip " + ag.accent }, logoSvg(meta.logo, "logo sm"), ag.platform),
        h("span", { class: "ad-role-txt" }, ag.role)),
      h("p", { class: "ad-blurb" }, ag.blurb)),
  ));

  // the work is per-client: choose a client to see what the agent made
  root.append(h("div", { class: "ad-sec-head ad-clients-head" },
    h("span", {}, "הלקוחות שאני מטפל בהם"),
    h("span", { class: "ad-sec-n" }, String(clients.length))));

  if (!clients.length) {
    root.append(h("div", { class: "cd-none" }, "המנוע עוד לא הכין תוכן לסוכן הזה השבוע"));
    return;
  }

  const list = h("div", { class: "ad-clients" });
  for (const c of clients) {
    list.append(h("div", {
      class: "acl-row", role: "button", tabindex: "0",
      onclick: () => openAgentClient(ch, c.key),
      onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openAgentClient(ch, c.key); } },
    },
      h("span", { class: "av lg", style: `background:${avColor(c.id || c.name)}` }, avLetter(c.name, c.id)),
      h("div", { class: "acl-id" },
        h("div", { class: "acl-name" }, c.name),
        h("div", { class: "acl-sub" }, c.pending
          ? `${c.pending} ${c.pending === 1 ? "ממתין" : "ממתינים"} לאישור`
          : (c.done ? `${c.done} כבר עבר השבוע` : "אין פריטים"))),
      c.pending
        ? h("span", { class: "acl-badge" }, String(c.pending))
        : h("span", { class: "acl-check" }, "✓"),
      h("span", { class: "acl-arrow", html: icon('<polyline points="15 18 9 12 15 6"/>') }),
    ));
  }
  root.append(list);
}

// ============================================================
// View: Agent → one client — what this agent made for this client.
// ============================================================
async function openAgentClient(ch, clientKey) {
  if (!AGENTS[ch]) return;
  state.view = "agentClient";
  state.currentAgentChannel = ch;
  state.currentClientId = clientKey;
  state.clientDetail = null;
  showSplit(false);
  renderChrome();
  renderAgentClient();
  // Pull the client's identity + weekly campaigns so the summary shows here too
  // ("entering a client, from anywhere"). Best-effort — if it fails the agent's
  // work still renders.
  try {
    const detail = await API.clientDetail(clientKey);
    if (state.view === "agentClient" && state.currentClientId === clientKey) {
      state.clientDetail = detail;
      renderAgentClient();
    }
  } catch (_) { /* summary just won't render */ }
}

function renderAgentClient() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view agent-client";
  root.replaceChildren();

  const ch = state.currentAgentChannel;
  const ag = AGENTS[ch];
  root.append(h("button", {
    class: "back-btn", onclick: () => openAgent(ch),
    html: icon(ICONS.back) + `<span>${ag ? "כל הלקוחות של " + ag.name : "חזרה"}</span>`,
  }));
  if (!ag) { root.append(emptyBox("🤖", "סוכן לא ידוע", "")); return; }

  const cid = state.currentClientId;
  const keyOf = (i) => i.client_id || i.client_name || "—";
  const pending = state.items.filter((i) => i.channel === ch && keyOf(i) === cid);
  const done = state.sent.filter((i) => i.channel === ch && keyOf(i) === cid);
  const head = pending[0] || done[0];
  const cname = agentClientName() || (head ? (head.client_name || "לקוחה") : "לקוחה");
  const meta = chMeta(ag.channel);

  root.append(h("div", { class: "agc-head" },
    h("span", { class: "av xl", style: `background:${avColor(cid)}` }, avLetter(cname, cid)),
    h("div", { class: "agc-id" },
      h("h2", {}, cname),
      h("div", { class: "agc-ctx" },
        h("span", { class: "agc-by" }, "מה " + ag.name + " הכין"),
        h("span", { class: "plat-chip " + ag.accent }, logoSvg(meta.logo, "logo sm"), ag.platform))),
  ));

  // Same per-client summary as the cockpit, when the detail is loaded for this
  // client — so context travels with you when you drill agent -> client.
  const detail = (state.clientDetail && state.clientDetail.client &&
    state.clientDetail.client.client_id === cid) ? state.clientDetail : null;
  if (detail) root.append(clientSummary(detail));

  const body = h("div", { class: "ad-body" },
    h("div", { class: "ad-sec-head" },
      h("span", {}, "מחכה לאישור שלך"),
      h("span", { class: "ad-sec-n" }, String(pending.length))));
  if (pending.length) {
    for (const it of pending) body.append(actionCard(it));
  } else {
    body.append(h("div", { class: "cd-none" },
      done.length ? "אין ממתינים — הכול אושר ללקוחה הזו ✓" : "אין פריטים ללקוחה הזו"));
  }
  root.append(body);

  if (done.length) {
    root.append(h("details", { class: "cd-done ad-done" },
      h("summary", {}, `כבר עבר השבוע (${done.length})`),
      ...done.map((it) => sentRow(it))));
  }

  if (state.editingId) {
    const ta = document.getElementById("copy-edit");
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
}

// ============================================================
// View: Clients directory (alternate lens) — every client + weekly progress
// ============================================================
function renderClientsView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view clients-view";
  root.replaceChildren();
  root.append(viewHead("הלקוחות", "מה צריך לקרות השבוע לכל לקוחה — לחיצה פותחת את הסקירה המלאה"));

  if (state.viewLoading) { root.append(gridSkeleton(3)); return; }
  if (!state.clients.length) {
    root.append(emptyBox("👥", "אין לקוחות עדיין", "כשיתווספו לקוחות לטבלה הם יופיעו פה."));
    return;
  }
  const grid = h("div", { class: "clients-grid" });
  for (const c of state.clients) grid.append(clientCard(c));
  root.append(grid);
}

function clientCard(c) {
  const pips = h("div", { class: "cc-channels" });
  for (const ch of CHANNEL_ORDER) {
    const p = c.channels?.[ch];
    if (p) pips.append(channelPip(ch, p));
  }
  const pending = c.pending_total || 0;
  const foot = pending
    ? h("div", { class: "cc-foot pend" }, `${pending} ${pending === 1 ? "ממתין" : "ממתינים"} לאישור`)
    : h("div", { class: "cc-foot ok" }, h("span", { class: "ok-dot" }), "הכול מאושר לשבוע");

  return h("div", {
    class: "client-card", role: "button", tabindex: "0",
    onclick: () => openProfile(c.client_id),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openProfile(c.client_id); } },
  },
    h("div", { class: "cc-top" },
      avatarEl(c.client_name, c.client_id, c.logo_url, "lg"),
      h("div", { class: "cc-id" },
        h("div", { class: "cc-name" }, c.client_name || "—"),
        c.instagram_handle && h("div", { class: "cc-handle" }, c.instagram_handle)),
      pending ? h("span", { class: "cc-badge" }, String(pending)) : h("span", { class: "cc-check" }, "✓"),
    ),
    h("div", { class: "cc-week" },
      h("div", { class: "cc-week-top" },
        h("span", {}, "התקדמות השבוע"),
        h("span", { class: "pct" }, `${c.week_pct || 0}%`)),
      progressBar(c.week_pct, "", "lg")),
    pips,
    foot,
  );
}

function channelPip(ch, p) {
  const meta = chMeta(ch);
  return h("div", { class: "pip" },
    logoSvg(meta.logo, "logo sm"),
    h("span", { class: "pip-name" }, chShort(ch)),
    progressBar(p.pct, meta.border, "sm"),
    h("span", { class: "pip-count" }, `${p.done}/${p.quota}`),
    p.pending ? h("span", { class: "pip-pend", title: "ממתינים לאישור" }, `+${p.pending}`) : null,
  );
}

// ============================================================
// Per-client summary — who the client is + this week's campaigns & strategy.
// Shared by the client cockpit and the agent->client view ("from anywhere").
// ============================================================
function ensureHttp(url) {
  if (!url) return "#";
  return /^https?:\/\//.test(url) ? url : "https://" + url;
}
function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso);
  if (isNaN(d.getTime())) return "";
  return `${d.getDate()}.${d.getMonth() + 1}`;
}
function fmtDateRange(a, b) {
  const x = fmtDate(a), y = fmtDate(b);
  if (x && y) return x === y ? x : `${x}–${y}`;
  return x || y || "";
}

// The identity card ("מי הלקוחה"). In `compact` mode the deeper context
// (audience / voice / website) folds behind a toggle so the cockpit stays light.
function clientIdentityCard(cl, { compact = false } = {}) {
  if (!(cl.blurb || cl.domain || cl.audience || cl.voice || cl.avoid || cl.website)) return null;
  const fact = (k, v) => h("div", { class: "cls-fact" },
    h("span", { class: "cls-k" }, k), h("span", { class: "cls-v" }, v));
  const linkFact = h("div", { class: "cls-fact" },
    h("span", { class: "cls-k" }, "אתר"),
    h("a", { class: "cls-link", href: ensureHttp(cl.website), target: "_blank", rel: "noopener" }, cl.website));

  const card = h("section", { class: "cls-card card" + (compact ? " compact" : "") },
    h("div", { class: "cls-eyebrow" }, "מי הלקוחה"),
    cl.blurb && h("p", { class: "cls-blurb" }, cl.blurb));

  const facts = h("div", { class: "cls-facts" });
  if (cl.domain) facts.append(fact("תחום", cl.domain));
  if (!compact) {
    if (cl.audience) facts.append(fact("הקהל", cl.audience));
    if (cl.voice) facts.append(fact("הטון", cl.voice));
    if (cl.website) facts.append(linkFact);
  }
  if (facts.children.length) card.append(facts);

  if (cl.avoid) card.append(h("div", { class: "cls-avoid" },
    h("span", { class: "cls-avoid-k" }, "לשים לב"), h("span", { class: "cls-avoid-v" }, cl.avoid)));

  if (compact && (cl.audience || cl.voice || cl.website)) {
    const more = h("div", { class: "cls-more-body" });
    if (cl.audience) more.append(fact("הקהל", cl.audience));
    if (cl.voice) more.append(fact("הטון", cl.voice));
    if (cl.website) more.append(linkFact);
    card.append(h("details", { class: "cls-more" },
      h("summary", {}, "עוד על הלקוחה"), more));
  }
  return card;
}

// The summary block: an identity card ("מי הלקוחה") + this week's campaign cards.
// Used by the agent->client view (the cockpit uses the campaign board instead).
function clientSummary(detail) {
  const cl = (detail && detail.client) || {};
  const topics = (detail && detail.weekly_topics) || [];
  const wrap = h("div", { class: "cl-summary" });

  const idCard = clientIdentityCard(cl);
  if (idCard) wrap.append(idCard);

  if (topics.length) {
    const sec = h("section", { class: "cl-campaigns" },
      h("div", { class: "clc-head" },
        h("span", {}, "הקמפיינים של השבוע"),
        h("span", { class: "clc-n" }, String(topics.length))));
    for (const t of topics) sec.append(topicCard(t));
    wrap.append(sec);
  }
  return wrap;
}

// One weekly campaign: category + name + dates, the strategy, what we want to
// say, and any deal/coupon/featured-items + a link to the landing page.
function topicCard(t, { compact = false } = {}) {
  const cat = t.topic_category || "";
  const msgs = (t.key_messages || []).filter(Boolean);
  const items = (t.featured_items || []).filter(Boolean);

  // In compact mode the campaign header already carries chip/name/dates, so the
  // strategy card drops its own top row to avoid duplication.
  const card = h("div", { class: "topic-card card " + cat + (compact ? " compact" : "") });
  if (!compact) card.append(
    h("div", { class: "tc-top" },
      cat && h("span", { class: "chip " + cat }, catLabel(cat)),
      h("span", { class: "tc-name" }, t.topic_name || "קמפיין"),
      t.priority === "high" && h("span", { class: "tc-prio" }, "עדיפות גבוהה"),
      h("span", { class: "tc-dates" }, fmtDateRange(t.start_date, t.end_date))));

  if (t.topic_description) card.append(h("div", { class: "tc-block" },
    h("span", { class: "tc-lbl" }, "האסטרטגיה שנקבעה השבוע"),
    h("p", { class: "tc-strategy" }, t.topic_description)));

  if (msgs.length) {
    const ul = h("ul", { class: "tc-msgs" });
    for (const m of msgs) ul.append(h("li", {}, m));
    card.append(h("div", { class: "tc-block" },
      h("span", { class: "tc-lbl" }, "מה אנחנו רוצים לומר"), ul));
  }

  const tags = h("div", { class: "tc-tags" });
  if (t.discount_value) tags.append(h("span", { class: "tc-tag deal" }, t.discount_value));
  if (t.coupon_code) tags.append(h("span", { class: "tc-tag code" }, "קוד: " + t.coupon_code));
  if (items.length) tags.append(h("span", { class: "tc-tag" }, "דגמים: " + items.join(" · ")));
  if (tags.children.length || t.landing_url) {
    const foot = h("div", { class: "tc-foot" });
    if (tags.children.length) foot.append(tags);
    if (t.landing_url) foot.append(h("a", {
      class: "tc-link", href: t.landing_url, target: "_blank", rel: "noopener",
    }, "דף הנחיתה של הקמפיין ↗"));
    card.append(foot);
  }
  return card;
}

// ============================================================
// View: Client profile (the read-first "home page" for a client)
// A calm, scannable page any team member can open to learn a client:
// who they are, channels in use, this week's strategy, knowledge notes.
// Separate from the operational cockpit (renderClientDetail) on purpose —
// the cockpit stays the place to act on drafts; this is the place to read.
// Both load the same /api/clients/{id} payload (state.clientDetail).
// ============================================================
async function openProfile(id) {
  state.view = "profile";
  state.currentClientId = id;
  showSplit(false);
  state.viewLoading = true;
  state.clientDetail = null;
  renderChrome();
  renderProfileView();
  await reloadClientDetail();
  state.viewLoading = false;
  renderChrome();
  renderProfileView();
}

function renderProfileView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view client-profile";
  root.replaceChildren();
  root.append(h("button", {
    class: "back-btn", onclick: () => goClients(),
    html: icon(ICONS.back) + "<span>כל הלקוחות</span>",
  }));

  if (state.viewLoading || !state.clientDetail) { root.append(detailSkeleton()); return; }
  const d = state.clientDetail;
  const cl = d.client;

  // Direction 1 — "תיק לקוח": the profile is the hub. Strategy leads (the page's
  // anchor), then the week status, then channels you drill into, then the FULL
  // authored knowledge file as collapsible cards, then links + notes.
  root.append(profileHero(d, cl));
  root.append(profileStrategy(d));
  root.append(profileDashboard(d));
  root.append(profileChannels(d));
  root.append(profileKnowledge(cl));
  root.append(profileKnowledgeDoc(cl));
  root.append(profileDocs(cl));
  root.append(profilePrevStrategies());
  root.append(profileNotes(d));
}

// Hero: portrait + identity + the two actions that live on this page —
// jump into the cockpit (drill-in, LEFT chevron in RTL), and set the logo.
function profileHero(d, cl) {
  const meta = h("div", { class: "pf-meta" });
  if (cl.instagram_handle) meta.append(h("span", { class: "pf-handle" }, cl.instagram_handle));
  meta.append(h("span", { class: "tier tier-" + cl.tier }, "תוכנית: " + tierLabel(cl.tier)));
  if (cl.website) meta.append(h("a", {
    class: "pf-weblink", href: ensureHttp(cl.website), target: "_blank", rel: "noopener",
  }, cl.website + " ↗"));

  const fileInput = h("input", {
    type: "file", accept: "image/*", class: "pf-file",
    onchange: (e) => { const f = e.target.files[0]; if (f) submitLogo(cl.client_id, f); e.target.value = ""; },
  });
  const logoBtn = h("button", {
    class: "btn btn-ghost btn-sm", type: "button", onclick: () => fileInput.click(),
  }, cl.logo_url ? "החלף לוגו" : "הוסף לוגו");

  const cta = h("button", {
    class: "btn btn-primary pf-cta", type: "button", onclick: () => openClient(cl.client_id),
    html: "<span>תא הבקרה — טיוטות לאישור</span>" + icon('<polyline points="15 18 9 12 15 6"/>'),
  });

  return h("section", { class: "pf-hero card" },
    h("div", { class: "pf-hero-main" },
      avatarEl(cl.client_name, cl.client_id, cl.logo_url, "xl"),
      h("div", { class: "pf-hero-id" },
        h("h2", { class: "pf-name" }, cl.client_name || "—"),
        cl.domain && h("div", { class: "pf-domain" }, cl.domain),
        meta)),
    h("div", { class: "pf-hero-actions" }, cta, logoBtn, fileInput));
}

async function submitLogo(id, file) {
  try {
    const form = new FormData();
    form.append("logo", file);
    const res = await API.uploadLogo(id, form);
    // Cache-bust so the freshly written file replaces the old one on screen.
    if (state.clientDetail?.client) {
      state.clientDetail.client.logo_url = res.logo_url ? res.logo_url + "?t=" + Date.now() : "";
    }
    renderProfileView();
    toast("הלוגו עודכן");
  } catch (err) {
    toast(err.message || "העלאת הלוגו נכשלה", { error: true });
  }
}

// A small at-a-glance: this week's progress + approved vs. still-pending.
function profileDashboard(d) {
  return h("section", { class: "pf-card card" },
    h("div", { class: "pf-eyebrow" }, "מצב השבוע"),
    h("div", { class: "pf-dash" },
      pfStat(`${d.week_pct || 0}%`, "התקדמות"),
      pfStat(String(d.done_total || 0), "טיוטות אושרו", "ok"),
      pfStat(String(d.pending_total || 0), "ממתינות לאישור", d.pending_total ? "pend" : "")),
    progressBar(d.week_pct, "", "lg"));
}
function pfStat(big, label, mod = "") {
  return h("div", { class: "pf-stat " + mod },
    h("div", { class: "pf-stat-big" }, big),
    h("div", { class: "pf-stat-lbl" }, label));
}

// Which channels this client actually uses (quota or any activity), and which
// are dormant — so a new team member sees the working surface at a glance.
function profileChannels(d) {
  const channels = d.channels || {};
  const cl = d.client || {};
  const list = h("div", { class: "pf-ch-list" });
  for (const ch of CHANNEL_ORDER) {
    const p = channels[ch];
    if (!p) continue;
    const activity = (p.done || 0) + (p.pending || 0);
    const used = (p.quota || 0) > 0 || activity > 0;
    const meta = chMeta(ch);
    const open = () => openClientChannel(cl.client_id, ch, cl.client_name);
    list.append(h("div", {
      class: "pf-ch" + (used ? "" : " off"),
      role: used ? "button" : null, tabindex: used ? "0" : null,
      onclick: used ? open : null,
      onkeydown: used
        ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }
        : null,
    },
      h("div", { class: "pf-ch-top" },
        h("div", { class: "pf-ch-id" },
          logoSvg(meta.logo, "logo sm"),
          h("span", { class: "pf-ch-name" }, chShort(ch))),
        used ? h("span", { class: "pf-ch-chev", html: icon('<polyline points="15 18 9 12 15 6"/>') }) : null),
      h("div", { class: "pf-ch-foot" },
        h("span", { class: "pf-ch-count" }, used ? `${p.done || 0}/${p.quota || 0}` : "—"),
        used && p.pending ? h("span", { class: "pf-ch-pend" }, `${p.pending} לאישור`) : null,
        h("span", { class: "pf-ch-state" }, used ? "לפתיחת הטיוטות" : "לא בשימוש"))));
  }
  return h("section", { class: "pf-card card" },
    h("div", { class: "pf-eyebrow" }, "ערוצים — לחיצה פותחת את הטיוטות"), list);
}

// Knowledge: reuse the full identity card (blurb / domain / audience / voice /
// avoid / website) so there's one source of truth for "who the client is".
function profileKnowledge(cl) {
  const idCard = clientIdentityCard(cl);
  if (idCard) return idCard;
  return h("section", { class: "pf-card card" },
    h("div", { class: "pf-eyebrow" }, "מי הלקוחה"),
    h("p", { class: "pf-empty-note" }, "עדיין לא הוזן מידע על הלקוחה."));
}

// Documents + links the team can open (Drive folder, website).
function profileDocs(cl) {
  const links = h("div", { class: "pf-links" });
  if (cl.drive_folder_url) links.append(pfLink("תיקיית Drive", cl.drive_folder_url));
  if (cl.website) links.append(pfLink("אתר הלקוחה", cl.website));
  const body = links.children.length
    ? links
    : h("p", { class: "pf-empty-note" }, "לא חוברו עדיין מסמכים או קישורים.");
  return h("section", { class: "pf-card card" },
    h("div", { class: "pf-eyebrow" }, "מסמכים וקישורים"), body);
}
function pfLink(label, url) {
  return h("a", {
    class: "pf-link", href: ensureHttp(url), target: "_blank", rel: "noopener",
  }, label + " ↗");
}

// The FULL authored knowledge file (client-knowledge/<id>.md), parsed by the
// backend into typed blocks and rendered as collapsible section cards — real
// boxes + hierarchy, not a text wall. Verbatim quotes survive byte-for-byte.
function profileKnowledgeDoc(cl) {
  const id = cl.client_id;
  const sec = h("section", { class: "pf-card card pf-kdoc-sec" },
    h("div", { class: "pf-eyebrow" }, "תיק הידע המלא"));
  const cached = state.knowledge[id];

  // Sentinel: undefined = not fetched, null = in flight, object = loaded.
  if (cached === undefined) {
    state.knowledge[id] = null;
    API.knowledge(id)
      .then((res) => { state.knowledge[id] = res || { available: false }; })
      .catch(() => { state.knowledge[id] = { available: false }; })
      .finally(() => {
        if (state.view === "profile" && state.currentClientId === id) renderProfileView();
      });
    sec.append(h("p", { class: "pf-kdoc-loading" }, "טוען את תיק הידע…"));
    return sec;
  }
  if (cached === null) {
    sec.append(h("p", { class: "pf-kdoc-loading" }, "טוען את תיק הידע…"));
    return sec;
  }
  if (!cached.available || !(cached.sections || []).length) {
    sec.append(h("p", { class: "pf-empty-note" },
      "תיק הידע המלא של הלקוחה עדיין לא הוזן במערכת."));
    return sec;
  }

  if (cached.provenance) sec.append(h("p", { class: "pf-kdoc-prov" }, cached.provenance));
  const doc = h("div", { class: "pf-kdoc" });
  for (const s of cached.sections) doc.append(knowledgeCard(s));
  sec.append(doc);
  return sec;
}

// One persona section → a collapsible card. Section 3 (סגנון השיווק) is the
// richest, so it opens by default; the rest start closed to keep the page calm.
function knowledgeCard(s) {
  const summary = h("summary", { class: "pf-kc-sum" },
    h("span", { class: "pf-kc-n" }, s.num || ""),
    h("span", { class: "pf-kc-title" }, s.heading || ""),
    h("span", { class: "pf-kc-ico", html: icon(ICONS.chev) }));
  return h("details", { class: "pf-kc", open: s.num === "3" ? "" : null },
    summary,
    h("div", { class: "pf-kc-body" }, ...knowledgeBlocks(s.blocks || [])));
}

// Typed blocks → elements. Verbatim blocks are set as TEXT (not html) so the
// client's real messages render exactly as written (emojis, breaks, *stars*).
function knowledgeBlocks(blocks) {
  return blocks.map((b) => {
    if (b.type === "sub") return h("h4", { class: "pf-kb-sub" }, b.text || "");
    if (b.type === "quote") return h("blockquote", { class: "pf-kb-q", html: mdInline(b.text || "") });
    if (b.type === "verbatim") return h("div", { class: "pf-kb-verb" }, b.text || "");
    if (b.type === "bullets") {
      return h("ul", { class: "pf-kb-ul" }, ...(b.items || []).map((it) => h("li", { html: mdInline(it) })));
    }
    if (b.type === "numbers") {
      return h("ol", { class: "pf-kb-ol" }, ...(b.items || []).map((it) => h("li", { html: mdInline(it) })));
    }
    return h("p", { class: "pf-kb-p", html: mdInline(b.text || "") });
  });
}

// Minimal inline markdown: escape HTML first, then bold only. Everything else
// stays literal — we never let a doc inject markup.
function mdInline(s) {
  const esc = String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

// This week's strategy: each campaign is collapsed by default; expand to read
// the full strategy card. Keeps the page calm but the detail one click away.
function profileStrategy(d) {
  const topics = d.weekly_topics || [];
  const sec = h("section", { class: "pf-card card pf-strategy" },
    h("div", { class: "pf-eyebrow" }, "האסטרטגיה השבועית"));
  if (!topics.length) {
    sec.append(h("p", { class: "pf-empty-note" }, "לא הוזנה אסטרטגיה לשבוע הזה."));
    return sec;
  }
  for (const t of topics) {
    const cat = t.topic_category || "";
    const summary = h("summary", { class: "pf-camp-sum" },
      cat && h("span", { class: "chip " + cat }, catLabel(cat)),
      h("span", { class: "pf-camp-name" }, t.topic_name || "קמפיין"),
      t.priority === "high" && h("span", { class: "tc-prio" }, "עדיפות גבוהה"),
      h("span", { class: "pf-camp-dates" }, fmtDateRange(t.start_date, t.end_date)),
      h("span", { class: "pf-camp-caret", html: icon(ICONS.chev) }));
    sec.append(h("details", { class: "pf-camp" }, summary, topicCard(t, { compact: true })));
  }
  return sec;
}

// Placeholder until we keep history — reassures the reader nothing's missing.
function profilePrevStrategies() {
  return h("section", { class: "pf-card card" },
    h("div", { class: "pf-eyebrow" }, "אסטרטגיות קודמות"),
    h("p", { class: "pf-empty-note" },
      "כאן יופיעו האסטרטגיות מהשבועות הקודמים. עדיין אין היסטוריה לתצוגה."));
}

// Editable team knowledge: free-text notes anyone can add about the client.
function profileNotes(d) {
  const notes = (d.notes || []).slice().reverse();
  const list = h("div", { class: "pf-notes-list" });
  if (notes.length) {
    for (const n of notes) {
      list.append(h("div", { class: "pf-note" },
        h("p", { class: "pf-note-text" }, n.text || ""),
        n.at && h("span", { class: "pf-note-at" }, fmtDate(n.at))));
    }
  } else {
    list.append(h("p", { class: "pf-empty-note" },
      "אין עדיין הערות. אפשר להוסיף כאן מידע שכל אחד מהצוות יוכל לקרוא."));
  }
  const ta = h("textarea", {
    class: "pf-note-input", rows: "3",
    placeholder: "להוסיף מידע על הלקוחה — קהל, העדפות, מה עובד…",
  });
  const btn = h("button", {
    class: "btn btn-primary btn-sm", type: "button",
    onclick: () => {
      const text = ta.value.trim();
      if (!text) { toast("אין מה להוסיף", { error: true }); return; }
      submitNote(d.client.client_id, text);
    },
  }, "הוספת הערה");
  return h("section", { class: "pf-card card" },
    h("div", { class: "pf-eyebrow" }, "ידע על הלקוחה"),
    list,
    h("div", { class: "pf-note-add" }, ta, btn));
}

async function submitNote(id, text) {
  try {
    const res = await API.addNote(id, new URLSearchParams({ text }));
    if (state.clientDetail) state.clientDetail.notes = res.notes || [];
    renderProfileView();
    toast("ההערה נוספה");
  } catch (err) {
    toast(err.message || "הוספת ההערה נכשלה", { error: true });
  }
}

// ============================================================
// View: Client detail (the weekly cockpit)
// ============================================================
function renderClientDetail() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view client-detail";
  root.replaceChildren();
  root.append(h("button", {
    class: "back-btn", onclick: () => goClients(),
    html: icon(ICONS.back) + "<span>כל הלקוחות</span>",
  }));

  if (state.viewLoading || !state.clientDetail) { root.append(detailSkeleton()); return; }
  const d = state.clientDetail;
  const cl = d.client;

  root.append(h("div", { class: "cd-head" },
    h("span", { class: "av xl", style: `background:${avColor(cl.client_id || cl.client_name)}` },
      avLetter(cl.client_name, cl.client_id)),
    h("div", { class: "cd-id" },
      h("h2", {}, cl.client_name || "—"),
      h("div", { class: "cd-meta" },
        cl.instagram_handle && h("span", { class: "cd-handle" }, cl.instagram_handle),
        h("span", { class: "tier tier-" + cl.tier }, "תוכנית: " + tierLabel(cl.tier)))),
    h("div", { class: "cd-week" },
      h("div", { class: "cd-week-pct" }, `${d.week_pct || 0}%`),
      h("div", { class: "cd-week-lbl" }, d.pending_total ? `${d.pending_total} ממתינים` : "הכול מאושר")),
  ));
  root.append(progressBar(d.week_pct, "", "lg cd-weekbar"));

  // Compact identity, then a thin per-channel progress strip, then the work
  // itself organized by campaign (the draft texts live one click inside each).
  const idCard = clientIdentityCard(cl, { compact: true });
  if (idCard) root.append(idCard);
  const strip = channelStrip(d);
  if (strip) root.append(strip);
  root.append(campaignBoard(d));

  if (state.editingId) {
    const ta = document.getElementById("copy-edit");
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
}

// A thin per-channel progress strip (story / email / whatsapp). It's the fast
// path: each pill drills straight into that channel's focused draft list for
// this client (openClientChannel) — the at-a-glance signal is now a button.
function channelStrip(d) {
  const cl = d.client || {};
  const strip = h("div", { class: "cd-chstrip" });
  for (const ch of CHANNEL_ORDER) {
    const data = d.channels?.[ch];
    if (!data) continue;
    const meta = chMeta(ch);
    const used = (data.quota || 0) > 0 || (data.done || 0) > 0 || (data.pending || 0) > 0;
    const open = () => openClientChannel(cl.client_id, ch, cl.client_name);
    strip.append(h("div", {
      class: "cd-chpill " + meta.border + (used ? "" : " off"),
      role: used ? "button" : null, tabindex: used ? "0" : null,
      onclick: used ? open : null,
      onkeydown: used
        ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }
        : null,
    },
      logoSvg(meta.logo, "logo sm"),
      h("span", { class: "ccp-name" }, chShort(ch)),
      h("span", { class: "ccp-prog" }, `${data.done}/${data.quota}`),
      data.pending
        ? h("span", { class: "ccp-pend" }, `${data.pending} לאישור`)
        : h("span", { class: "ccp-ok" }, "✓"),
      used ? h("span", { class: "ccp-chev", html: icon('<polyline points="15 18 9 12 15 6"/>') }) : null));
  }
  return strip.children.length ? strip : null;
}

function groupByChannel(items) {
  const out = {};
  for (const it of items) (out[it.channel] = out[it.channel] || []).push(it);
  return out;
}

// The campaign-centric work board. Every draft is bucketed under its campaign
// (by topic_id); each campaign is a collapsed card you expand to reach its
// drafts. This replaces the old "all channels, all drafts open at once" stack.
function campaignBoard(d) {
  const topics = d.weekly_topics || [];
  const channels = d.channels || {};
  const cl = d.client || {};

  const buckets = new Map();
  const ensure = (id) => {
    if (!buckets.has(id)) buckets.set(id, { pending: [], done: [] });
    return buckets.get(id);
  };
  for (const ch of CHANNEL_ORDER) {
    const data = channels[ch] || {};
    for (const it of (data.pending_items || [])) ensure(it.topic_id || "").pending.push(it);
    for (const it of (data.done_items || [])) ensure(it.topic_id || "").done.push(it);
  }

  // Init open-state once per client: open the first campaign that has pending
  // work, so actionable drafts show immediately without a click.
  const cid = d.client?.client_id || null;
  if (state.openTopicsFor !== cid) {
    state.openTopicsFor = cid;
    const firstPending = topics.find((t) => (buckets.get(t.topic_id)?.pending || []).length);
    state.openTopics = new Set(firstPending ? [firstPending.topic_id] : []);
  }

  const sec = h("section", { class: "cd-campaigns" });
  sec.append(h("div", { class: "cd-work-head" },
    h("span", {}, "מה הצוות הכין השבוע"),
    h("span", { class: "cd-work-sub" }, "מסודר לפי קמפיין — לחיצה פותחת את הטיוטות")));

  const matched = new Set();
  for (const t of topics) {
    matched.add(t.topic_id);
    sec.append(campaignCard(t, buckets.get(t.topic_id) || { pending: [], done: [] }, cl));
  }

  // Orphan drafts — topic_id matched no weekly_topic. Never hide them.
  const orphan = { pending: [], done: [] };
  for (const [id, b] of buckets) {
    if (matched.has(id)) continue;
    orphan.pending.push(...b.pending);
    orphan.done.push(...b.done);
  }
  if (orphan.pending.length || orphan.done.length) sec.append(orphanCard(orphan, cl));

  if (!topics.length && !orphan.pending.length && !orphan.done.length) {
    sec.append(h("div", { class: "cd-none" }, "אין עדיין קמפיינים לשבוע הזה"));
  }
  return sec;
}

function campaignCard(t, bucket, cl) {
  const cat = t.topic_category || "";
  const pendN = bucket.pending.length;
  const doneN = bucket.done.length;
  const open = !!(state.openTopics && state.openTopics.has(t.topic_id));
  const chN = campaignChannelCount(bucket);

  const badge = pendN
    ? h("span", { class: "camp-badge pend" }, `${pendN} לאישור`)
    : (doneN ? h("span", { class: "camp-badge ok" }, "הכול אושר ✓")
             : h("span", { class: "camp-badge none" }, "אין טיוטות"));

  const head = h("button", {
    class: "camp-head" + (open ? " open" : ""), type: "button",
    "aria-expanded": open ? "true" : "false",
    onclick: () => toggleCampaign(t.topic_id),
  },
    h("span", { class: "camp-caret", html: icon(ICONS.chev) }),
    cat && h("span", { class: "chip " + cat }, catLabel(cat)),
    h("span", { class: "camp-name" }, t.topic_name || "קמפיין"),
    t.priority === "high" && h("span", { class: "camp-prio" }, "עדיפות גבוהה"),
    chN ? h("span", { class: "camp-chcount" }, `${chN} ${chN === 1 ? "ערוץ" : "ערוצים"}`) : null,
    h("span", { class: "camp-dates" }, fmtDateRange(t.start_date, t.end_date)),
    badge,
  );

  const card = h("div", { class: "camp-card card " + cat + (open ? " open" : "") }, head);
  if (open) card.append(campaignBody(t, bucket, cl));
  return card;
}

// Distinct channels that actually carry a draft (pending or done) — the
// "3 ערוצים" signal in the collapsed header.
function campaignChannelCount(bucket) {
  const set = new Set();
  for (const it of bucket.pending) set.add(it.channel);
  for (const it of bucket.done) set.add(it.channel);
  return set.size;
}

// Expanded campaign: the strategy (compact) + the drafts as COMPACT one-line
// rows grouped by channel. The full body no longer dumps into the cockpit —
// clicking a row drills into the focused per-channel list with that draft open
// (Direction 1: the cockpit navigates; reading/approving lives in the split).
function campaignBody(t, bucket, cl) {
  const body = h("div", { class: "camp-body" });

  body.append(topicCard(t, { compact: true }));

  if (bucket.pending.length) {
    const byCh = groupByChannel(bucket.pending);
    const drafts = h("div", { class: "camp-drafts" });
    for (const ch of CHANNEL_ORDER) {
      const list = byCh[ch];
      if (!list || !list.length) continue;
      drafts.append(h("div", { class: "camp-chgroup" },
        channelGroupHead(cl, ch, list.length),
        ...list.map((it) => campDraftRow(cl, it))));
    }
    body.append(drafts);
  } else {
    body.append(h("div", { class: "cd-none camp-empty" },
      bucket.done.length ? "אין ממתינים — הכול אושר בקמפיין הזה ✓"
                         : "המנוע עוד לא הכין טיוטות לקמפיין הזה"));
  }

  if (bucket.done.length) {
    body.append(h("details", { class: "cd-done" },
      h("summary", {}, `כבר טופלו בקמפיין (${bucket.done.length})`),
      ...bucket.done.map((it) => sentRow(it, { compact: true }))));
  }
  return body;
}

// One compact draft row in the cockpit — channel logo + topic + a one-line
// preview + a drill chevron. Opens the focused split straight onto this draft.
function campDraftRow(cl, it) {
  const meta = channelMeta(it);
  const open = () => openClientChannel(cl.client_id, it.channel, cl.client_name, it.record_id);
  return h("button", {
    class: "camp-draft-row", type: "button", onclick: open,
  },
    logoSvg(meta.logo, "logo sm"),
    h("span", { class: "cdr-prev" }, rowPreview(it) || "טיוטה"),
    storyMissingMedia(it) ? h("span", { class: "warn-dot", title: "חסרה מדיה" }) : null,
    h("span", { class: "cdr-chev", html: icon('<polyline points="15 18 9 12 15 6"/>') }));
}

// Channel sub-head inside an open campaign — also clickable: drills into the
// whole channel's focused list for this client.
function channelGroupHead(cl, ch, n) {
  const meta = chMeta(ch);
  const open = () => openClientChannel(cl.client_id, ch, cl.client_name);
  return h("button", {
    class: "camp-chhead", type: "button", onclick: open,
  },
    logoSvg(meta.logo, "logo sm"),
    h("span", { class: "camp-chname" }, chShort(ch)),
    h("span", { class: "camp-chn" }, `${n} לאישור`),
    h("span", { class: "camp-chhead-chev", html: icon('<polyline points="15 18 9 12 15 6"/>') }));
}

// Drafts whose topic_id matched no weekly_topic — shown open so nothing hides.
function orphanCard(orphan, cl) {
  const pendN = orphan.pending.length;
  const card = h("div", { class: "camp-card card orphan open" },
    h("div", { class: "camp-head static" },
      h("span", { class: "camp-name" }, "טיוטות נוספות"),
      pendN ? h("span", { class: "camp-badge pend" }, `${pendN} לאישור`)
            : h("span", { class: "camp-badge ok" }, "הכול אושר ✓")));
  const body = h("div", { class: "camp-body" });
  if (pendN) {
    const byCh = groupByChannel(orphan.pending);
    const drafts = h("div", { class: "camp-drafts" });
    for (const ch of CHANNEL_ORDER) {
      const list = byCh[ch];
      if (!list || !list.length) continue;
      drafts.append(h("div", { class: "camp-chgroup" },
        channelGroupHead(cl, ch, list.length),
        ...list.map((it) => campDraftRow(cl, it))));
    }
    body.append(drafts);
  }
  if (orphan.done.length) body.append(h("details", { class: "cd-done" },
    h("summary", {}, `כבר טופלו (${orphan.done.length})`),
    ...orphan.done.map((it) => sentRow(it, { compact: true }))));
  card.append(body);
  return card;
}

function toggleCampaign(id) {
  if (!state.openTopics) state.openTopics = new Set();
  if (state.openTopics.has(id)) state.openTopics.delete(id);
  else state.openTopics.add(id);
  renderClientDetail();
}

// A self-contained approval moment used inside the client cockpit.
function actionCard(item) {
  const meta = channelMeta(item);
  const head = h("div", { class: "act-head" },
    item.topic_category && h("span", { class: "chip " + item.topic_category }, catLabel(item.topic_category)),
    item.topic_name && h("span", { class: "act-topic" }, item.topic_name),
    h("span", { class: "time" }, timeAgo(item.created_at)),
  );
  return h("div", { class: "act-card card " + meta.border },
    head,
    h("div", { class: "act-body" }, ...channelContent(item)),
    channelActions(item));
}

// ============================================================
// View: Channels overview -> drill into one channel
// ============================================================
function renderChannelsView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view channels-view";
  root.replaceChildren();
  root.append(viewHead("הערוצים", "מה ממתין לאישור בכל ערוץ — לחיצה פותחת את כל הפריטים שצריך לשלוח בערוץ"));

  if (state.viewLoading) { root.append(gridSkeleton(3)); return; }
  const agg = aggregateChannels();
  const grid = h("div", { class: "channels-grid" });
  for (const ch of CHANNEL_ORDER) grid.append(channelCard(ch, agg[ch]));
  root.append(grid);
}

function aggregateChannels() {
  const agg = {};
  for (const ch of CHANNEL_ORDER) agg[ch] = { done: 0, pending: 0, quota: 0, clients: 0 };
  for (const c of state.clients) {
    for (const ch of CHANNEL_ORDER) {
      const p = c.channels?.[ch];
      if (!p) continue;
      agg[ch].done += p.done; agg[ch].pending += p.pending; agg[ch].quota += p.quota;
      if (p.pending) agg[ch].clients += 1;
    }
  }
  return agg;
}

function channelCard(ch, a) {
  const meta = chMeta(ch);
  const pct = a.quota ? Math.min(100, Math.round((100 * a.done) / a.quota)) : 0;
  return h("div", {
    class: "channel-card card " + meta.border, role: "button", tabindex: "0",
    onclick: () => openChannel(ch),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openChannel(ch); } },
  },
    h("div", { class: "chc-top" },
      logoSvg(meta.logo, "logo"),
      h("span", { class: "chc-name" }, chShort(ch)),
      a.pending
        ? h("span", { class: "chc-badge" }, String(a.pending))
        : h("span", { class: "chc-badge ok" }, "✓")),
    h("div", { class: "chc-line" }, a.pending ? `${a.pending} ממתינים לאישור` : "אין ממתינים כרגע"),
    h("div", { class: "chc-prog" },
      progressBar(pct, meta.border, "lg"),
      h("span", { class: "chc-pct" }, `${a.done}/${a.quota}`)),
    h("div", { class: "chc-sub" }, a.clients ? `אצל ${a.clients} ${a.clients === 1 ? "לקוחה" : "לקוחות"}` : "כל הלקוחות מעודכנים"),
  );
}

// ============================================================
// View: Already sent ("כבר נשלח")
// ============================================================
function renderSentView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view sent-view";
  root.replaceChildren();
  root.append(viewHead("כבר נשלח", "כל מה שאושר השבוע. אפשר להחזיר פריט לתור אם צריך."));

  if (state.viewLoading) { root.append(listSkeleton(5)); return; }
  if (!state.sent.length) {
    root.append(emptyBox("📭", "עוד לא נשלח כלום השבוע", "ברגע שתאשרי טיוטות הן יופיעו פה."));
    return;
  }
  const list = h("div", { class: "sent-list" });
  for (const it of state.sent) list.append(sentRow(it));
  root.append(list);
}

function sentRow(it, { compact = false } = {}) {
  const meta = channelMeta(it);
  const reopen = compact ? null : h("button", {
    class: "btn btn-ghost btn-sm reopen",
    html: icon(ICONS.back) + "<span>החזר לתור</span>",
    onclick: (e) => { e.stopPropagation(); reopenItem(it); },
  });
  return h("div", { class: "sent-row" + (compact ? " compact" : "") },
    logoSvg(meta.logo, "logo sm"),
    h("div", { class: "sr-body" },
      h("div", { class: "sr-top" },
        !compact && h("span", { class: "sr-client" }, it.client_name || "—"),
        it.topic_category && h("span", { class: "chip " + it.topic_category }, catLabel(it.topic_category))),
      h("div", { class: "sr-prev" }, sentPreview(it))),
    h("span", { class: "sr-status" }, sentStatusLabel(it)),
    h("span", { class: "time" }, timeAgo(it.created_at)),
    reopen,
  );
}

async function reopenItem(it) {
  try {
    await API.action(it.channel, it.record_id, "reopen");
    state.queueLoaded = false; // pending pool changed
    toast("הוחזר לתור ✓");
    await reloadSent();
    renderSentView();
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// ============================================================
// View: Upgrade / feature-request — a static router. The dashboard
// never edits its own code; this screen explains how the system
// actually grows and gets fixed: through the Aimprove improve-agents
// (Eliav / Adi / Maayan) + Git, via the agent portal. It only routes.
// ============================================================

// Improve links. The agent portal is the live Aimprove portal where Nesya
// reaches Eliav / Adi / Maayan. The Git primer lives inside the interface
// (upGitSteps) — no external guide leads the user out. User emails are NOT
// collected in-app — access is granted behind the scenes per registered email.
const IMPROVE_LINKS = {
  portalUrl: "https://kaas-portal.onrender.com/dashboard",  // Aimprove agent portal
  gitInstallUrl: "https://git-scm.com/downloads",
};

// The three improve-agents that grow / fix the system. Each request type
// routes to the one who owns it.
const IMPROVE_AGENTS = {
  eliav: { name: "אליאב", role: "בונה הסוכנים",
    blurb: "בונה סוכן חדש מאפס — מהרעיון ועד עובד מותקן שיודע לעשות את המשימה." },
  adi: { name: "עדי", role: "מעצבת ה-UI/UX",
    blurb: "אחראית על איך הממשק נראה ומתנהג. שינוי בעיצוב, בזרימה או בחוויה — דרכה." },
  maayan: { name: "מעיין", role: "מהנדסת הפייפליינים",
    blurb: "בונה ומתקנת את האוטומציות שמאחורי הקלעים. פיצ'ר חדש או תקלה במנוע — אצלה." },
};

const UPGRADE_OPTIONS = [
  { id: "agent", emoji: "🤖", agent: "eliav",
    title: "להוסיף סוכן חדש", desc: "עובד חדש לצוות, שיודע משימה שעדיין אין לנו." },
  { id: "ui", emoji: "🎨", agent: "adi",
    title: "לשנות משהו בממשק", desc: "עיצוב, כפתורים, או הזרימה בין המסכים." },
  { id: "feature", emoji: "✨", agent: "maayan",
    title: "להוסיף פיצ'ר", desc: "יכולת חדשה במערכת הקיימת." },
  { id: "bug", emoji: "🔧", agent: "maayan",
    title: "לתקן באג", desc: "משהו לא עובד כמו שצריך, וצריך תיקון." },
];

function goUpgrade() {
  state.view = "upgrade";
  showSplit(false);
  renderChrome();
  renderUpgradeView();
}

function renderUpgradeView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view upgrade-view";
  root.replaceChildren();
  root.append(viewHead("שדרוג ובקשת פיצ'ר",
    "רוצה יכולת חדשה, שינוי בממשק, או שמשהו לא עובד? בחרי מה הכי קרוב — ואני אראה לך עם מי עובדים ואיך."));

  // The locked principle, stated up front: this screen routes, never edits.
  root.append(h("div", { class: "up-principle" },
    h("span", { class: "up-principle-ic", html: icon('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>') }),
    h("div", { class: "up-principle-tx" },
      h("strong", {}, "הדאשבורד הזה לא משנה את עצמו."),
      h("span", {}, " כל שינוי במערכת נעשה יחד עם סוכני אִימפּרוּב — לא כאן. המסך הזה רק מראה למי לפנות.")),
  ));

  // Option cards.
  const grid = h("div", { class: "up-options" });
  for (const opt of UPGRADE_OPTIONS) grid.append(upgradeOptionCard(opt));
  root.append(grid);

  // Reveal panel (after a pick).
  if (state.upgradePick) {
    const opt = UPGRADE_OPTIONS.find((o) => o.id === state.upgradePick);
    if (opt) root.append(upgradeReveal(opt));
  }
}

function upgradeOptionCard(opt) {
  const active = state.upgradePick === opt.id;
  return h("button", {
    class: "up-card" + (active ? " active" : ""), type: "button",
    "aria-pressed": active ? "true" : "false",
    onclick: () => {
      state.upgradePick = opt.id;
      renderUpgradeView();
      requestAnimationFrame(() =>
        document.querySelector(".up-reveal")?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    },
  },
    h("span", { class: "up-card-emoji" }, opt.emoji),
    h("span", { class: "up-card-tx" },
      h("span", { class: "up-card-title" }, opt.title),
      h("span", { class: "up-card-desc" }, opt.desc)),
    // drill-in affordance points left (RTL convention).
    h("span", { class: "up-card-arrow", html: icon('<polyline points="15 18 9 12 15 6"/>') }),
  );
}

function upgradeReveal(opt) {
  const ag = IMPROVE_AGENTS[opt.agent];
  const wrap = h("div", { class: "up-reveal" });

  // 1) Who you talk to for this kind of request.
  wrap.append(h("div", { class: "up-route" },
    h("div", { class: "up-route-head" },
      h("span", { class: "up-route-for" }, opt.title),
      h("span", { class: "up-route-sep", html: icon('<polyline points="15 18 9 12 15 6"/>') }),
      h("span", { class: "up-route-to" }, "מדברים עם")),
    h("div", { class: "up-agent" },
      h("span", { class: "av lg", style: `background:${avColor(ag.name)}` }, ag.name[0]),
      h("div", { class: "up-agent-tx" },
        h("div", { class: "up-agent-name" }, ag.name),
        h("div", { class: "up-agent-role" }, ag.role),
        h("div", { class: "up-agent-blurb" }, ag.blurb))),
  ));

  // 2) How — the portal + Git primer (shared across all request types).
  wrap.append(upgradeHowto());
  return wrap;
}

function upgradeHowto() {
  const box = h("div", { class: "up-howto" });
  box.append(h("h3", { class: "up-howto-h" }, "איך מתחילים"));

  // Step 1 — enter the agent portal. Access is by registered email, set up
  // behind the scenes (never collected here).
  box.append(upStep("1", "כניסה לפורטל הסוכנים",
    "שם נמצאים אליאב, עדי ומעיין — הצוות שבונה ומתחזק את המערכת, ואותו מקום שדרכו את כבר עובדת איתם.",
    h("div", {},
      portalButton("כניסה לפורטל", IMPROVE_LINKS.portalUrl, "קישור הפורטל יתווסף בקרוב"),
      h("p", { class: "up-fineprint" },
        "הגישה נפתחת לפי האימייל שלך, שמוגדר מראש מאחורי הקלעים. אם הכניסה לא עובדת — שלהבת מוסיפה את האימייל להרשאות."))));

  // Step 2 — the one-time Git primer, fully self-contained inside the system
  // (upGitSteps); no external guide leads the user out, no screenshots live here.
  box.append(upStep("2", "Git — פעם אחת בלבד",
    "Git מושך את הקוד למחשב ומאפשר לעדכן אותו. מתקינים פעם אחת, ואז הסוכנים מריצים בשבילך את הפקודות — לא צריך לזכור כלום.",
    h("div", {},
      upGitSteps(),
      h("div", { class: "up-step-actions" },
        portalButton("הורדת Git", IMPROVE_LINKS.gitInstallUrl, "")))));

  // The responsible-changes note.
  box.append(h("p", { class: "up-note" },
    "כל שינוי נשמר ב-Git לפני שמפעילים אותו — ככה תמיד אפשר לחזור אחורה אם משהו לא יושב."));
  return box;
}

// Concise, self-contained Git steps (mirrors handoff/git-להתחלה.md) so the
// explanation lives inside the system, not only behind a link.
function upGitSteps() {
  const steps = [
    ["פותחים חשבון ב-", h("strong", {}, "github.com"), " ומוסרים את שם המשתמש לשלהבת — היא מוסיפה אתכם לריפו הפרטי."],
    ["מתקינים Git מ-", h("strong", {}, "git-scm.com"), " (לוחצים Next על כל המסכים ואז Install)."],
    ["בודקים שעבד: ב-Command Prompt מקלידים ", h("code", {}, "git --version"), "."],
    ["מורידים את הפרויקט: ", h("code", {}, "git clone <כתובת שתקבלו>"), "."],
    ["לעדכון בעתיד: מתוך התיקייה מריצים ", h("code", {}, "git pull"), "."],
  ];
  const ol = h("ol", { class: "up-git-steps" });
  for (const parts of steps) ol.append(h("li", {}, ...parts));
  return ol;
}

function upStep(n, title, body, action) {
  return h("div", { class: "up-step" },
    h("span", { class: "up-step-n" }, n),
    h("div", { class: "up-step-body" },
      h("div", { class: "up-step-title" }, title),
      h("p", { class: "up-step-text" }, body),
      action));
}

// A link button that stays honest when the URL is not wired up yet:
// a real anchor when present, a "coming soon" button (with toast) when not.
function portalButton(label, url, pendingHint, ghost = false) {
  const cls = "btn " + (ghost ? "btn-ghost" : "btn-primary") + " btn-sm up-link";
  if (url) {
    return h("a", { class: cls, href: ensureHttp(url), target: "_blank", rel: "noopener" },
      h("span", {}, label),
      h("span", { class: "up-link-ic", html: icon('<path d="M7 17 17 7"/><path d="M7 7h10v10"/>') }));
  }
  return h("button", {
    class: cls + " pending", type: "button", title: pendingHint || "",
    onclick: () => toast(pendingHint || "הקישור יתווסף בקרוב"),
  }, h("span", {}, label), h("span", { class: "up-soon" }, "בקרוב"));
}

// ============================================================
// Shared intake bits (used by meeting #2.2 + onboarding #2.3)
// ============================================================
// A labelled field: title + optional hint + the control itself.
function intakeField(label, hint, control, opts = {}) {
  return h("div", { class: "intake-field" },
    h("label", { class: "intake-label" }, label, opts.required && h("span", { class: "intake-req" }, "*")),
    hint && h("p", { class: "intake-hint" }, hint),
    control);
}

// The file-drop affordance (a styled <label> wrapping a hidden file input).
function intakeFile(accept, placeholder, current, onpick) {
  return h("label", { class: "intake-file" + (current ? " has-file" : "") },
    h("input", {
      type: "file", accept, class: "intake-file-input",
      onchange: (e) => onpick((e.target.files && e.target.files[0]) || null),
    }),
    h("span", { class: "intake-file-ic", html: icon('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>') }),
    h("span", { class: "intake-file-tx" }, current || placeholder));
}

// Multi-file affordance: pick any files (accumulates across picks), each
// removable. ``accept`` may be empty to allow every file type. ``onadd`` gets
// the newly-picked File[]; ``onremove`` gets the index to drop.
function intakeFiles(accept, placeholder, files, onadd, onremove) {
  const wrap = h("div", { class: "intake-files" });
  wrap.append(h("label", { class: "intake-file" },
    h("input", {
      type: "file", accept: accept || false, multiple: true, class: "intake-file-input",
      onchange: (e) => { onadd(Array.from(e.target.files || [])); e.target.value = ""; },
    }),
    h("span", { class: "intake-file-ic", html: icon('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>') }),
    h("span", { class: "intake-file-tx" }, placeholder)));
  if (files && files.length) {
    const list = h("ul", { class: "intake-file-list" });
    files.forEach((f, i) => list.append(h("li", { class: "intake-file-row" },
      h("span", { class: "intake-file-name" }, f.name),
      h("button", { class: "intake-file-x", type: "button", "aria-label": "הסר קובץ",
        onclick: () => onremove(i) }, "×"))));
    wrap.append(list);
  }
  return wrap;
}

// ============================================================
// View: Meeting intake (feature 2.2 — feed the system)
// ============================================================
// Upload a weekly-meeting recording -> the extractor self-transcribes + pulls
// the week's campaigns (dry-run, nothing written) -> review -> confirm to add
// them to the client's board. Stages: intake -> processing -> review -> done
// (or error). Nothing is ever sent or published.

function freshMeeting() {
  return {
    stage: "intake", clientId: "", file: null, fileName: "", meetingDate: "",
    jobId: null, topics: [], error: "", written: 0, confirming: false,
  };
}

function goMeeting() {
  state.view = "meeting";
  showSplit(false);
  if (!state.meeting) state.meeting = freshMeeting();
  renderChrome();
  renderMeetingView();
  if (!state.clients.length) {
    API.clients()
      .then((d) => { state.clients = d.clients || []; if (state.view === "meeting") renderMeetingView(); })
      .catch(() => {});
  }
}

// Real clients only (drop the "unassigned" orphan bucket — you can't feed it).
function meetingClients() {
  return (state.clients || []).filter((c) => c.client_id && c.client_id !== "__unassigned__");
}
function clientNameById(id) {
  return (meetingClients().find((c) => c.client_id === id) || {}).client_name || "הלקוחה";
}

function renderMeetingView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view meeting-view";
  root.replaceChildren();
  const m = state.meeting || (state.meeting = freshMeeting());

  root.append(viewHead("הזנת פגישה",
    "מעלים הקלטה של פגישת לקוח — המערכת מתמללת לבד, מוציאה את הקמפיינים של השבוע, ואת מאשרת. שום דבר לא נשלח."));

  if (m.stage === "processing") root.append(meetingProcessing(m));
  else if (m.stage === "review") root.append(meetingReview(m));
  else if (m.stage === "done") root.append(meetingDone(m));
  else if (m.stage === "error") root.append(meetingError(m));
  else root.append(meetingIntakeForm(m));
}

function meetingIntakeForm(m) {
  const box = h("div", { class: "intake-card card" });

  // Client picker.
  const select = h("select", {
    class: "intake-select", "aria-label": "בחירת לקוחה",
    onchange: (e) => { m.clientId = e.target.value; renderMeetingView(); },
  });
  select.append(h("option", { value: "", disabled: true, selected: !m.clientId }, "בחרי לקוחה…"));
  for (const c of meetingClients())
    select.append(h("option", { value: c.client_id, selected: m.clientId === c.client_id }, c.client_name));
  box.append(intakeField("לקוחה", "לאיזו לקוחה שייכת הפגישה?", select, { required: true }));

  // Recording file (audio only — video is not accepted).
  box.append(intakeField("הקלטת הפגישה", "קובץ אודיו של הפגישה (למשל הקלטה מהטלפון). אין צורך לתמלל מראש.",
    intakeFile("audio/*", "בחרי קובץ אודיו של ההקלטה", m.fileName,
      (f) => { m.file = f; m.fileName = f ? f.name : ""; renderMeetingView(); }),
    { required: true }));

  // Optional meeting date.
  box.append(intakeField("תאריך הפגישה (לא חובה)", "עוזר לשייך את הקמפיינים לשבוע הנכון.",
    h("input", {
      type: "date", class: "intake-date", value: m.meetingDate || "",
      onchange: (e) => { m.meetingDate = e.target.value; },
    })));

  // Honest "behind the scenes" note: the transcription engine + the LIVE key.
  box.append(h("p", { class: "intake-note" },
    "מאחורי הקלעים: ההקלטה נשלחת לתמלול אוטומטי במנוע ", h("strong", {}, "Google Gemini"),
    ", ואז המערכת מוציאה את הקמפיינים. במצב חי צריך חשבון Google עם מפתח מחובר (ראו מדריך ההתקנה)."));

  box.append(h("div", { class: "intake-actions" },
    h("button", {
      class: "btn btn-primary intake-submit", type: "button",
      disabled: !(m.clientId && m.file), onclick: () => submitMeeting(m),
    }, "הזן פגישה")));
  return box;
}

function submitMeeting(m) {
  if (!(m.clientId && m.file)) return;
  m.stage = "processing"; m.error = "";
  renderMeetingView();
  const form = new FormData();
  form.append("client_id", m.clientId);
  form.append("recording", m.file, m.fileName || "recording");
  if (m.meetingDate) form.append("meeting_date", m.meetingDate);
  API.meetingIntake(form)
    .then((res) => { m.jobId = res.job_id; pollMeeting(m, m.jobId); })
    .catch((err) => { m.stage = "error"; m.error = err.message || "ההעלאה נכשלה"; renderMeetingView(); });
}

// Poll the async extraction job. Guards on view + jobId so navigating away (or
// starting a new job) stops the loop cleanly.
function pollMeeting(m, jobId) {
  const stale = () => state.view !== "meeting" || !state.meeting || state.meeting.jobId !== jobId;
  if (stale()) return;
  API.meetingJob(jobId)
    .then((job) => {
      if (stale()) return;
      if (job.status === "review") { m.topics = job.topics || []; m.stage = "review"; renderMeetingView(); }
      else if (job.status === "error") { m.stage = "error"; m.error = job.error || "העיבוד נכשל"; renderMeetingView(); }
      else setTimeout(() => pollMeeting(m, jobId), 1500);
    })
    .catch((err) => { if (!stale()) { m.stage = "error"; m.error = err.message || "העיבוד נכשל"; renderMeetingView(); } });
}

function meetingProcessing(m) {
  return h("div", { class: "intake-card card intake-status" },
    h("div", { class: "spinner" }),
    h("div", { class: "intake-status-tx" },
      h("div", { class: "intake-status-title" }, "מתמלל ומנתח את הפגישה…"),
      h("p", { class: "intake-status-sub" },
        "המערכת מאזינה להקלטה ומוציאה את הקמפיינים של השבוע. זה לוקח רגע — אפשר להישאר במסך.")));
}

function meetingReview(m) {
  const n = m.topics.length;
  const name = clientNameById(m.clientId);
  const wrap = h("div", { class: "intake-review" });
  wrap.append(h("div", { class: "intake-review-head card" },
    h("strong", { class: "intake-review-h" }, `${n} קמפיינים זוהו מהפגישה`),
    h("span", { class: "intake-review-sub" }, `אישור יוסיף אותם ללוח של ${name}. שום דבר לא נשלח ללקוחה.`)));

  if (!n) {
    wrap.append(emptyBox("🔍", "לא זוהו קמפיינים",
      "לא הצלחנו להוציא קמפיינים מההקלטה הזו. אפשר לנסות הקלטה אחרת."));
  } else {
    const list = h("div", { class: "intake-topics" });
    for (const t of m.topics) list.append(topicCard(t));
    wrap.append(list);
  }

  const actions = h("div", { class: "intake-actions intake-review-actions" });
  actions.append(h("button", {
    class: "btn btn-ghost", type: "button",
    onclick: () => { state.meeting = freshMeeting(); renderMeetingView(); },
  }, "ביטול"));
  if (n) actions.append(h("button", {
    class: "btn btn-primary", type: "button", disabled: m.confirming,
    onclick: () => confirmMeeting(m),
  }, m.confirming ? "מאשר…" : `אשר והוסף ${n} קמפיינים`));
  wrap.append(actions);
  return wrap;
}

function confirmMeeting(m) {
  if (m.confirming) return;
  m.confirming = true; renderMeetingView();
  API.meetingConfirm(m.jobId)
    .then((res) => { m.written = res.written || 0; m.stage = "done"; m.confirming = false; renderMeetingView(); })
    .catch((err) => { m.confirming = false; m.stage = "error"; m.error = err.message || "האישור נכשל"; renderMeetingView(); });
}

function meetingDone(m) {
  const name = clientNameById(m.clientId);
  const box = h("div", { class: "intake-card card intake-done" },
    h("div", { class: "intake-done-ic", html: icon('<path d="M20 6 9 17l-5-5"/>') }),
    h("div", { class: "intake-status-title" }, `נוספו ${m.written} קמפיינים ללוח של ${name}`),
    h("p", { class: "intake-status-sub" },
      "הם מחכים עכשיו בלוח השבועי. הכותבים (סטורי · מייל · וואטסאפ) ינסחו מהם טיוטות — ואת תאשרי כל אחת לפני שיוצאת."));
  box.append(h("div", { class: "intake-actions" },
    h("button", { class: "btn btn-primary", type: "button", onclick: () => openClient(m.clientId) }, `ללוח של ${name}`),
    h("button", { class: "btn btn-ghost", type: "button",
      onclick: () => { state.meeting = freshMeeting(); renderMeetingView(); } }, "הזן פגישה נוספת")));
  return box;
}

function meetingError(m) {
  const box = h("div", { class: "intake-card card intake-error" },
    h("div", { class: "intake-error-ic", html: icon('<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>') }),
    h("div", { class: "intake-status-title" }, "משהו השתבש"),
    h("p", { class: "intake-status-sub" }, m.error || "נסי שוב."));
  box.append(h("div", { class: "intake-actions" },
    h("button", {
      class: "btn btn-primary", type: "button",
      onclick: () => { const keep = m.clientId; state.meeting = freshMeeting(); state.meeting.clientId = keep; renderMeetingView(); },
    }, "חזרה לטופס")));
  return box;
}

// ============================================================
// View: Client onboarding intake (feature 2.3 — grow the system)
// ============================================================
// Collect a new client's basics + optional chat export. The inputs are staged
// (git-ignored) and the screen returns an honest "received" — the profile
// generation pipeline does not exist yet, so nothing is generated here.

function freshOnboard() {
  return {
    stage: "intake", clientName: "", igHandle: "", website: "", contact: "",
    businessInfo: "", logo: null, logoName: "", materials: [],
    error: "", busy: false, slug: "",
  };
}

function goOnboard() {
  state.view = "onboard";
  showSplit(false);
  if (!state.onboard) state.onboard = freshOnboard();
  renderChrome();
  renderOnboardView();
}

function renderOnboardView() {
  const root = document.getElementById("view");
  if (!root) return;
  root.className = "view onboard-view";
  root.replaceChildren();
  const m = state.onboard || (state.onboard = freshOnboard());

  root.append(viewHead("אונבורדינג ללקוח",
    "מוסיפים לקוח חדש למערכת: הפרטים הבסיסיים והחומרים. נאסוף הכול במקום אחד — וזה ייכנס לתהליך בניית הפרופיל."));

  if (m.stage === "done") root.append(onboardDone(m));
  else if (m.stage === "error") root.append(onboardError(m));
  else root.append(onboardIntakeForm(m));
}

function onboardIntakeForm(m) {
  const box = h("div", { class: "intake-card card" });

  box.append(intakeField("שם הלקוח / העסק", "איך קוראים ללקוחה החדשה?",
    h("input", {
      type: "text", class: "intake-text", placeholder: "לדוגמה: סטודיו רותה", value: m.clientName || "",
      oninput: (e) => { m.clientName = e.target.value; const btn = box.querySelector(".intake-submit"); if (btn) btn.disabled = !m.clientName.trim(); },
    }), { required: true }));

  box.append(intakeField("שם משתמש באינסטגרם (לא חובה)", "הכינוי בלבד, למשל talyabarstyle.",
    h("input", {
      type: "text", class: "intake-text", placeholder: "@username", value: m.igHandle || "",
      oninput: (e) => { m.igHandle = e.target.value; },
    })));

  box.append(intakeField("אתר העסק (לא חובה)", "כתובת האתר — נשתמש בה כדי ללמוד על העסק, וגם כדי למשוך לוגו.",
    h("input", {
      type: "url", class: "intake-text", placeholder: "https://example.co.il", value: m.website || "",
      oninput: (e) => { m.website = e.target.value; },
    })));

  box.append(intakeField("איש קשר (לא חובה)", "טלפון או מייל לחזרה.",
    h("input", {
      type: "text", class: "intake-text", placeholder: "טלפון או אימייל", value: m.contact || "",
      oninput: (e) => { m.contact = e.target.value; },
    })));

  box.append(intakeField("על העסק (לא חובה)", "תחום, קהל, טון, מה חשוב שנדע — כמה שיותר, יותר טוב.",
    h("textarea", {
      class: "intake-textarea", rows: "4", placeholder: "תחום, קהל יעד, סגנון, דברים שחשוב לשים לב אליהם…",
      oninput: (e) => { m.businessInfo = e.target.value; },
    }, m.businessInfo || "")));

  box.append(intakeField("לוגו (לא חובה)", "קובץ תמונה של הלוגו — יופיע בכרטיס הלקוחה ובדף הפרופיל.",
    intakeFile("image/*", "בחרי קובץ לוגו", m.logoName,
      (f) => { m.logo = f; m.logoName = f ? f.name : ""; renderOnboardView(); })));

  // Ideas: there is no single "right" file at the start — show what helps.
  box.append(onboardIdeas());

  box.append(intakeField("חומרים (לא חובה)",
    "אפשר להעלות כמה קבצים שרוצים, מכל סוג — ראו רעיונות למעלה.",
    intakeFiles("", "בחרי קבצים להעלאה (אפשר כמה)", m.materials,
      (added) => { m.materials = (m.materials || []).concat(added); renderOnboardView(); },
      (i) => { m.materials.splice(i, 1); renderOnboardView(); })));

  box.append(h("div", { class: "intake-actions" },
    h("button", {
      class: "btn btn-primary intake-submit", type: "button",
      disabled: !(m.clientName || "").trim(), onclick: () => submitOnboard(m),
    }, "שליחה לאונבורדינג")));
  return box;
}

// "What is worth uploading?" — the team rarely has a chat export on day one,
// so guide them toward whatever they do have.
function onboardIdeas() {
  const ideas = [
    "ייצוא צ'אט וואטסאפ או טלגרם עם הלקוחה",
    "תמלול של פגישה",
    "מסמכים שהלקוחה שלחה — בריף, מצגת, מסמך מיתוג",
    "דוגמאות לתוכן קודם — פוסטים, מיילים, סטוריז",
    "קובץ עם קהל היעד, הטון והערכים של העסק",
    "כל חומר אחר שעוזר להכיר את העסק",
  ];
  const list = h("ul", { class: "intake-ideas-list" });
  for (const it of ideas) list.append(h("li", {}, it));
  return h("div", { class: "intake-ideas" },
    h("div", { class: "intake-ideas-h" }, "מה כדאי להעלות?"), list);
}

function submitOnboard(m) {
  if (!(m.clientName || "").trim() || m.busy) return;
  m.busy = true;
  const btn = document.querySelector(".onboard-view .intake-submit");
  if (btn) { btn.disabled = true; btn.textContent = "שולח…"; }
  const form = new FormData();
  form.append("client_name", m.clientName.trim());
  if (m.igHandle) form.append("instagram_handle", m.igHandle.trim());
  if (m.website) form.append("website", m.website.trim());
  if (m.contact) form.append("contact", m.contact.trim());
  if (m.businessInfo) form.append("business_info", m.businessInfo.trim());
  if (m.logo) form.append("logo", m.logo, m.logoName || "logo");
  for (const f of (m.materials || [])) form.append("materials", f, f.name);
  API.onboardingIntake(form)
    .then((res) => { m.slug = res.slug || ""; m.stage = "done"; m.busy = false; renderOnboardView(); })
    .catch((err) => { m.busy = false; m.stage = "error"; m.error = err.message || "השליחה נכשלה"; renderOnboardView(); });
}

function onboardDone(m) {
  const box = h("div", { class: "intake-card card intake-done" },
    h("div", { class: "intake-done-ic", html: icon('<path d="M20 6 9 17l-5-5"/>') }),
    h("div", { class: "intake-status-title" }, `קיבלנו את הפרטים של ${m.clientName || "הלקוחה"}`),
    h("p", { class: "intake-status-sub" },
      "החומרים נשמרו וייכנסו לתהליך בניית הפרופיל. בניית הפרופיל האוטומטית עדיין בהקמה — בינתיים אנחנו אוספים את כל מה שצריך כדי שהלקוחה תיכנס למערכת חלק."));
  box.append(h("div", { class: "intake-actions" },
    h("button", {
      class: "btn btn-primary", type: "button",
      onclick: () => { state.onboard = freshOnboard(); renderOnboardView(); },
    }, "אונבורדינג ללקוח נוסף")));
  return box;
}

function onboardError(m) {
  const box = h("div", { class: "intake-card card intake-error" },
    h("div", { class: "intake-error-ic", html: icon('<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>') }),
    h("div", { class: "intake-status-title" }, "משהו השתבש"),
    h("p", { class: "intake-status-sub" }, m.error || "נסי שוב."));
  box.append(h("div", { class: "intake-actions" },
    h("button", { class: "btn btn-primary", type: "button",
      onclick: () => { state.onboard.stage = "intake"; renderOnboardView(); } }, "חזרה לטופס")));
  return box;
}

// ---- shared view bits (head / skeletons / empty) -----------------------
function viewHead(title, sub) {
  return h("div", { class: "view-head" },
    h("h2", {}, title),
    sub && h("p", { class: "view-sub" }, sub));
}
function gridSkeleton(n = 3) {
  const cards = [];
  for (let i = 0; i < n; i++) {
    cards.push(h("div", { class: "sk-card" },
      h("div", { class: "sk-box", style: "height:42px;width:42px;border-radius:999px" }),
      h("div", { class: "sk-box sk-line" }),
      h("div", { class: "sk-box sk-line short" })));
  }
  return h("div", { class: "clients-grid skeleton" }, ...cards);
}
function listSkeleton(n = 5) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push(h("div", { class: "sk-row" },
      h("div", { class: "sk-box sk-logo" }),
      h("div", { class: "sk-box sk-line" + (i % 2 ? " short" : "") })));
  }
  return h("div", { class: "skeleton" }, ...rows);
}
function detailSkeleton() {
  return h("div", { class: "skeleton" },
    h("div", { class: "sk-row" },
      h("div", { class: "sk-box", style: "height:56px;width:56px;border-radius:999px" }),
      h("div", { class: "sk-box sk-line" })),
    listSkeleton(3));
}
function emptyBox(emoji, big, small) {
  return h("div", { class: "empty" },
    h("div", {},
      h("div", { class: "ico" }, emoji),
      h("div", { class: "big" }, big),
      h("div", { class: "small" }, small)));
}

// ---- toast (success + Undo) --------------------------------------------
let toastTimer = null;
function toast(text, { undo = null, error = false } = {}) {
  const wrap = document.getElementById("toast-wrap");
  wrap.replaceChildren();
  if (toastTimer) clearTimeout(toastTimer);

  const node = h("div", { class: "toast" + (error ? " err" : "") },
    !error && h("span", { class: "ic", html: icon(ICONS.check) }),
    h("span", {}, text),
    undo && h("button", { class: "undo", onclick: () => doUndo(undo) }, "בטל"),
  );
  wrap.append(node);
  toastTimer = setTimeout(() => wrap.replaceChildren(), error ? 8000 : 6000);
}

async function doUndo(undo) {
  document.getElementById("toast-wrap").replaceChildren();
  try {
    await API.action(undo.channel, undo.id, "reopen");
    if (state.focus && state.focusDone > 0) state.focusDone -= 1;
    if (!state.focus && state.view === "client") {
      state.queueLoaded = false;
      await reloadClientDetail();
      renderChrome();
      renderClientDetail();
    } else if (!state.focus && state.view === "agent") {
      state.queueLoaded = false;
      await reloadAgent();
      renderChrome();
      renderAgentDetail();
    } else if (!state.focus && state.view === "agentClient") {
      state.queueLoaded = false;
      await reloadAgent();
      renderChrome();
      renderAgentClient();
    } else if (!state.focus && state.view === "sent") {
      state.queueLoaded = false;
      await reloadSent();
      renderSentView();
    } else {
      await loadQueue();
      if (!state.focus) state.selectedId = undo.id;
      renderAll();
    }
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// ---- empty + skeleton ---------------------------------------------------
function emptyState() {
  return h("div", { class: "empty" },
    h("div", {},
      h("div", { class: "ico" }, "✨"),
      h("div", { class: "big" }, "הכול מאושר"),
      h("div", { class: "small" }, "אין מה לבדוק כרגע. כשהמנוע יכין טיוטות חדשות הן יופיעו פה.")));
}
function skeleton() {
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push(h("div", { class: "sk-row" },
      h("div", { class: "sk-box sk-logo" }),
      h("div", { class: "sk-box sk-line" + (i % 2 ? " short" : "") })));
  }
  return h("div", { class: "skeleton" }, ...rows);
}

// ---- lens switcher + keyboard ------------------------------------------
function wireLens() {
  document.querySelectorAll(".lens button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.lens = btn.dataset.lens;
      document.querySelectorAll(".lens button").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("on", on);
        b.setAttribute("aria-checked", on ? "true" : "false");
      });
      renderQueue();
    });
  });
}
function wireDialog() {
  document.getElementById("return-cancel").addEventListener("click", closeReturn);
  document.getElementById("return-confirm").addEventListener("click", confirmReturn);
  document.getElementById("return-overlay").addEventListener("click", (e) => {
    if (e.target.id === "return-overlay") closeReturn();
  });
  document.getElementById("confirm-cancel").addEventListener("click", closeSendConfirm);
  document.getElementById("confirm-ok").addEventListener("click", confirmSend);
  document.getElementById("confirm-overlay").addEventListener("click", (e) => {
    if (e.target.id === "confirm-overlay") closeSendConfirm();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!document.getElementById("confirm-overlay").hidden) {
      closeSendConfirm();
      e.stopImmediatePropagation();
    } else if (!document.getElementById("return-overlay").hidden) {
      closeReturn();
      e.stopImmediatePropagation(); // don't let Esc also exit focus mode
    }
  });
}
function wireShortcuts() {
  document.addEventListener("keydown", (e) => {
    // Focus mode: Esc cancels an open edit, else exits focus. A/E/R use on-card buttons.
    if (state.focus) {
      if (e.key === "Escape") {
        if (anyDialogOpen()) return; // dialog owns Esc
        e.preventDefault();
        if (state.editingId) { state.editingId = null; renderFocus(); }
        else exitFocus();
      }
      return;
    }
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "textarea" || tag === "input") return;
    if (anyDialogOpen()) return;
    if (e.key === "f" || e.key === "F") { e.preventDefault(); enterFocus(); return; }
    const item = currentItem();
    if (!item || state.editingId) return;
    const meta = channelMeta(item);
    if (e.key === "a" || e.key === "A") { e.preventDefault(); sendOrApprove(item); }
    else if ((e.key === "e" || e.key === "E") && meta.canEdit) { e.preventDefault(); state.editingId = item.record_id; rerender(); }
    else if ((e.key === "r" || e.key === "R") && meta.canReturn) { e.preventDefault(); openReturn(item); }
  });
}

// ---- boot ---------------------------------------------------------------
wireLens();
wireDialog();
wireShortcuts();
wireFocus();
wireNav();
wireChrome();
init();
