"use strict";
/* 吉伊桌宠前端：状态机 + 台词 + 菜单/备忘录/番茄钟/设置
   在 Tauri 里通过 window.__TAURI__ 与 Rust 通信；浏览器预览时自动降级。 */

const $ = (s) => document.querySelector(s);
const app = $("#app");
const stage = $("#stage");
const bubble = $("#bubble");
const bubbleText = $("#bubble-text");
const TAURI = window.__TAURI__ || null;
const invoke = TAURI && TAURI.core ? TAURI.core.invoke : null;

/* ---------------- 持久化 ---------------- */
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem("chiikawa-pet:" + key);
      return v === null ? fallback : JSON.parse(v);
    } catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem("chiikawa-pet:" + key, JSON.stringify(value)); } catch (e) {}
  }
};

/* 称呼与快捷打开：
   - 新用户（还没有存档）：称呼默认「主人」，快捷打开是 3 个空位，自己在设置里填名称和应用路径。
   - 已有存档（老用户）：原样保留——存档里没有称呼字段时按原来的称呼迁移，
     已填的快捷名称/路径/apps 兜底名都不动；只有旧版网址/HTML 路径
     （打开会进浏览器）按名称换成 /Applications/<名称>.app。
   台词里的 {称呼} 是占位符，显示时替换成 settings.title。 */
const EMPTY_LINKS = () => [
  { name: "", path: "", apps: [] },
  { name: "", path: "", apps: [] },
  { name: "", path: "", apps: [] }
];
const savedSettings = store.get("settings", null);
const hasSavedSettings = !!(savedSettings && typeof savedSettings === "object" && !Array.isArray(savedSettings));
const settings = Object.assign(
  { size: 1, opacity: 1, speech: 1, alwaysTop: true, water: false, sound: true,
    waterMins: 45, pomoMins: 25, restMins: 5, timerMins: 10,
    title: hasSavedSettings ? "妈咪" : "主人", links: EMPTY_LINKS() },
  hasSavedSettings ? savedSettings : {}
);
function cleanTitle(v) {
  const t = String(v == null ? "" : v).replace(/[<>&"'`]/g, "").trim().slice(0, 12);
  return t || "主人";
}
settings.title = cleanTitle(settings.title);
function ownerTitle() { return cleanTitle(settings.title); }
function withTitle(text) { return String(text).split("{称呼}").join(ownerTitle()); }
settings.links = (Array.isArray(settings.links) ? settings.links : EMPTY_LINKS()).map((l) => {
  const link = (l && typeof l === "object") ? l : {};
  const name = String(link.name || "").trim();
  let path = String(link.path || "").trim();
  let apps = Array.isArray(link.apps) ? link.apps.filter((a) => typeof a === "string" && a.trim()) : [];
  if (path && (/^https?:\/\//.test(path) || /\.html?$/i.test(path))) {
    // 旧存档的网址/HTML 路径：按名称换成 app 路径，名称和兜底名保留
    path = name ? "/Applications/" + name + ".app" : "";
    if (name && !apps.includes(name)) apps = [name].concat(apps);
    if (name && !apps.includes(name + "网页版")) apps.push(name + "网页版");
  }
  return { name, path, apps };
});
while (settings.links.length < 3) settings.links.push({ name: "", path: "", apps: [] });
function saveSettings() { store.set("settings", settings); }
saveSettings(); // 把迁移后的称呼/快捷（或新用户默认值）落盘，之后不再迁移

/* ---------------- 台词库（吉伊语气：软软短短，跟着状态走） ---------------- */
const LINES = {
  idle: [
    "那个…{称呼}在忙吗…",
    "嗯…吉伊在这里哦",
    "{称呼}…要不要休息一下…",
    "呜…好安静呀",
    "那个那个…吉伊陪着{称呼}",
    "啊…！{称呼}看吉伊了",
    "嗯嗯…今天也要加油…",
    "{称呼}…喝水了吗…",
    "吉伊…乖乖的哦",
    "那个…想吃点甜甜的…"
  ],
  typing: [
    "嗯…嗯！{称呼}好厉害",
    "哒哒哒…吉伊也敲",
    "那个…代码在长大…",
    "嗯！跟上{称呼}了",
    "呜…好快好快",
    "{称呼}…吉伊帮你敲一半…"
  ],
  think: [
    "那个…那个…",
    "嗯…嗯…想一想…",
    "呜…有点难…",
    "那个…马上就想到了…"
  ],
  sleep: [
    "呼…呼…",
    "嗯…梦到{称呼}了…",
    "那个…再睡一小会儿…",
    "呼…甜甜的梦…"
  ],
  sing: [
    "啦…啦啦…♪",
    "嗯哼哼…♪",
    "那个…唱给{称呼}听…♪",
    "啦啦…啦…♪"
  ],
  hop: [
    "啊…！蹦蹦",
    "嗯！跳起来了",
    "那个…好开心呀",
    "呜哇…飞起来了…"
  ],
  poke: [
    "啊…！痒痒的",
    "嗯…{称呼}戳吉伊了",
    "那个…再戳一下…？",
    "呜…脸软软的哦"
  ],
  water: [
    "{称呼}…喝口水吧…",
    "那个…吉伊也渴了…",
    "嗯…休息一下眼睛…"
  ],
  pomoDone: [
    "啊…！时间到啦",
    "{称呼}…休息一下吧…",
    "嗯！专注完了…好棒"
  ],
  greet: [
    "啊…！{称呼}来了",
    "那个…吉伊等{称呼}好久了",
    "嗯…今天也陪着{称呼}"
  ]
};
let lastLine = "";
function pickLine(kind) {
  const pool = LINES[kind] || LINES.idle;
  let line = pool[Math.floor(Math.random() * pool.length)];
  if (pool.length > 1) {
    while (line === lastLine) line = pool[Math.floor(Math.random() * pool.length)];
  }
  lastLine = line;
  return withTitle(line);
}

/* ---------------- 气泡 ---------------- */
let bubbleTimer = null;
/* 气泡自适应：按每个动作姿势图的实际头顶位置跟随，躺下/蹦起都保持正常间隔 */
const POSE_TOP = { idle:.03, typing:.03, sleep:.225, hop:.065, sing:.03, think:.03 };
function placeBubble() {
  const r = $("#pet-img").getBoundingClientRect();
  if (!r.height) return;
  const topFrac = POSE_TOP[state] != null ? POSE_TOP[state] : .03;
  const headTop = r.top + r.height * topFrac;
  bubble.style.bottom = Math.round(window.innerHeight - headTop + 12) + "px";
  const cx = r.left + r.width / 2;
  bubble.style.left = Math.round(Math.max(86, Math.min(window.innerWidth - 86, cx))) + "px";
}
/* 气泡跟随只在气泡显示时跑 rAF，平时不占帧 */
let bubbleRaf = null;
function bubbleLoop() {
  if (!bubble.classList.contains("show")) { bubbleRaf = null; return; }
  placeBubble();
  bubbleRaf = requestAnimationFrame(bubbleLoop);
}
function say(text, ms) {
  if (!document.querySelector(".panel:not([hidden])")) {
    bubbleText.textContent = withTitle(text);
    placeBubble();
    bubble.classList.add("show");
    if (!bubbleRaf) bubbleRaf = requestAnimationFrame(bubbleLoop);
  }
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => bubble.classList.remove("show"), ms || 3400);
}
function sayKind(kind, ms) { say(pickLine(kind), ms); }

/* ---------------- 状态机 ---------------- */
let state = "idle";
let stateTimer = null;      // 临时状态回到 idle
let idleSince = Date.now(); // 最近一次活动
let lastKeyAt = 0;
let manualUntil = 0;        // 点播动作的保护期
let sleepEnteredAt = 0;

const STATUS_TEXT = {
  idle: "陪{称呼}中…", typing: "跟{称呼}一起敲…", sleep: "在小窝里睡着了…",
  hop: "蹦蹦跳跳中…", sing: "小声唱歌中…", think: "思考中…"
};

/* 动作帧姿势图：按状态切换（统一画布、底部对齐） */
const POSES = {
  idle: "assets/pose-idle.png", typing: "assets/pose-typing-a.png",
  sleep: "assets/pose-sleep.png", hop: "assets/pose-hop-a.png",
  sing: "assets/pose-sing.png", think: "assets/pose-think.png"
};
const TYPING_FRAMES = ["assets/pose-typing-a.png", "assets/pose-typing-b.png"];
const HOP_FRAMES = ["assets/pose-hop-a.png", "assets/pose-hop-b.png"]; // 左脚抬 / 右脚抬，交替
[...Object.values(POSES), ...TYPING_FRAMES, ...HOP_FRAMES].forEach((src) => { const i = new Image(); i.src = src; if (i.decode) i.decode().catch(() => {}); });
const petImg = $("#pet-img");
let typingFrameIdx = 0;
let lastTypingFlipAt = 0;
let typingStopTimer = null;
function showPose(name) {
  const src = POSES[name] || POSES.idle;
  if (!petImg.src.endsWith(src)) petImg.src = src;
}
function flipTypingFrame() {
  const now = performance.now();
  if (now - lastTypingFlipAt < 55) return; // 极快连打时合并到约 18 帧/秒，避免闪烁，其余按键即时跟随
  lastTypingFlipAt = now;
  typingFrameIdx = 1 - typingFrameIdx;
  petImg.src = TYPING_FRAMES[typingFrameIdx];
  app.dataset.typingFrame = typingFrameIdx ? "b" : "a";
}
function startTypingFrames() {
  typingFrameIdx = 0;
  lastTypingFlipAt = performance.now();
  petImg.src = TYPING_FRAMES[0];
  app.dataset.typingFrame = "a";
}
function stopTypingFrames() {
  if (typingStopTimer) clearTimeout(typingStopTimer);
  typingStopTimer = null;
}

/* 蹦蹦跳：只往前跳——4 跳单调向右前进（不往后退、不翻面），
   到右端后淡出、从左端淡入继续往前；落地换脚，抛物线+压扁拉伸 */
let hopRaf = null, hopStartAt = 0, hopLastHop = -1;
const HOP_PERIOD = 720;    // 每跳毫秒
const HOP_COUNT = 4;       // 一趟往前 4 跳
const HOP_RESET = 360;     // 右端淡出/左端淡入
function startHop() {
  stopHop();
  hopStartAt = performance.now();
  hopLastHop = -1;
  const wrap = $("#pet-wrap"), shadow = $("#ground-shadow");
  const cycle = HOP_PERIOD * HOP_COUNT + HOP_RESET;
  const frame = (now) => {
    if (state !== "hop") { stopHop(); return; }
    const t = (now - hopStartAt) % cycle;
    const resetting = t >= HOP_PERIOD * HOP_COUNT;
    const hopIdx = Math.min(HOP_COUNT - 1, Math.floor(t / HOP_PERIOD));
    const phase = resetting ? 0 : (t % HOP_PERIOD) / HOP_PERIOD;
    if (hopIdx !== hopLastHop && !resetting) {           // 落地瞬间换脚
      hopLastHop = hopIdx;
      petImg.src = HOP_FRAMES[hopIdx % 2];
    }
    if (resetting) hopLastHop = -1;
    // 水平：只往前——每跳内 smoothstep 前进一格，跳间短暂停顿蓄力，绝不后退
    const step = resetting ? 1 : hopIdx + (phase < 0.18 ? 0 : (() => { const u = (phase - 0.18) / 0.82; return u * u * (3 - 2 * u); })());
    const prog = resetting ? 1 : step / HOP_COUNT;
    const x = -42 + prog * 84;
    // 淡出重置：右端淡出后在左端淡入，避免倒退感
    let fade = 1;
    if (resetting) {
      const rp = (t - HOP_PERIOD * HOP_COUNT) / HOP_RESET;
      fade = rp < 0.5 ? 1 - rp * 2 : (rp - 0.5) * 2;
    }
    const air = resetting ? 0 : Math.sin(Math.PI * Math.min(1, Math.max(0, (phase - 0.1) / 0.9)));
    const y = -27 * air;
    const crouch = !resetting && phase < 0.18 ? Math.sin(Math.PI * phase / 0.18) : 0; // 起跳前下蹲蓄力
    const squash = 1 - 0.07 * crouch + 0.02 * air - (phase > 0.92 && !resetting ? 0.05 : 0);
    const stretch = 1 + 0.055 * crouch - 0.012 * air;
    const tilt = 3.2 * air - 1.2 * crouch;               // 始终朝前倾，不反向
    const shownX = resetting && (t - HOP_PERIOD * HOP_COUNT) / HOP_RESET >= 0.5 ? -42 : x;
    wrap.style.opacity = fade.toFixed(2);
    wrap.style.transform = "translateX(calc(-50% + " + shownX.toFixed(1) + "px)) translateY(" + y.toFixed(1) +
      "px) rotate(" + tilt.toFixed(2) + "deg) scale(" + stretch.toFixed(3) + "," + squash.toFixed(3) + ")";
    shadow.style.left = "calc(50% + " + shownX.toFixed(1) + "px)";
    shadow.style.transform = "translateX(-50%) scaleX(" + (1 - 0.3 * air).toFixed(3) + ")";
    shadow.style.opacity = String((0.95 - 0.42 * air) * fade);
    const outfit = $("#pet-outfit");
    if (outfit) outfit.style.transform = "translateY(" + (-2.6 * air + 1.6 * crouch).toFixed(2) + "px) rotate(" + (-tilt * 0.4).toFixed(2) + "deg)";
    hopRaf = requestAnimationFrame(frame);
  };
  hopRaf = requestAnimationFrame(frame);
}
function stopHop() {
  if (hopRaf) cancelAnimationFrame(hopRaf);
  hopRaf = null;
  const wrap = $("#pet-wrap"), shadow = $("#ground-shadow");
  if (wrap) { wrap.style.transform = ""; wrap.style.opacity = ""; }
  if (shadow) { shadow.style.left = ""; shadow.style.transform = ""; shadow.style.opacity = ""; }
  const outfit = $("#pet-outfit"); if (outfit) outfit.style.transform = "";
}

function setState(next, opts) {
  opts = opts || {};
  state = next;
  app.dataset.state = next;
  if (next === "sleep") sleepEnteredAt = Date.now();
  if (next === "typing") { stopHop(); startTypingFrames(); }
  else if (next === "hop") { stopTypingFrames(); petImg.src = HOP_FRAMES[0]; startHop(); }
  else { stopTypingFrames(); stopHop(); showPose(next); }
  $("#menu-status").textContent = withTitle(STATUS_TEXT[next] || "陪{称呼}中…");
  try { renderOutfit(); } catch (e) { /* 游戏数据尚未初始化时跳过，启动渲染会补上 */ }
  if (opts.say !== false) sayKind(next);
  clearTimeout(stateTimer);
  if (opts.duration) {
    stateTimer = setTimeout(() => { pokeActivity(); setState("idle", { say: false }); }, opts.duration);
  }
}
function pokeActivity() { idleSince = Date.now(); }

/* 敲键盘：真实全局按键 / 窗口按键 / 演示都走这里 */
function onKeyActivity() {
  pokeActivity();
  lastKeyAt = Date.now();
  if (state !== "typing") setState("typing");
  else flipTypingFrame(); // 每次真实按键立刻换爪尖帧，不等定时器
  if (!typingStopTimer) {
    const checkStop = () => {
      typingStopTimer = null;
      if (state !== "typing") return;
      if (Date.now() - lastKeyAt >= 2400 && Date.now() > manualUntil) setState("idle", { say: false });
      else typingStopTimer = setTimeout(checkStop, 400);
    };
    typingStopTimer = setTimeout(checkStop, 400);
  }
}

/* 自动行为调度 */
const SPEECH_GAP = [60000, 30000, 14000]; // 少 / 中 / 多
let nextSpeechAt = Date.now() + 6000;
let nextRandomAt = Date.now() + 12000;
setInterval(() => {
  const now = Date.now();
  const panelOpen = !!document.querySelector(".panel:not([hidden])");
  // 长时间无操作 -> 睡觉
  if (state !== "sleep" && now - idleSince > 100000 && now > manualUntil && !panelOpen) {
    setState("sleep");
    return;
  }
  if (state === "sleep" && now > manualUntil && now - idleSince < 100000 && idleSince > sleepEnteredAt + 1000) setState("idle", { say: false });
  // 随机小动作
  if (state === "idle" && now > nextRandomAt && now > manualUntil && !panelOpen) {
    nextRandomAt = now + 18000 + Math.random() * 17000;
    const act = ["hop", "hop", "sing", "sing", "think", "sleep"][Math.floor(Math.random() * 6)];
    const dur = act === "sleep" ? 22000 : 5500 + Math.random() * 2000;
    manualUntil = now + dur;
    setState(act, { duration: dur });
    return;
  }
  // 待机碎碎念
  if ((state === "idle" || state === "sleep") && now > nextSpeechAt && !panelOpen) {
    nextSpeechAt = now + SPEECH_GAP[settings.speech] * (0.75 + Math.random() * 0.6);
    sayKind(state);
  }
}, 1000);

/* ---------------- 点击 / 拖动（提起晃动，松手落下弹一下，位置记住） ---------------- */
let downAt = null;
let dropFallback = null;
function endDrag() {
  windowDragActive = false;
  if (pendingCollapse) syncWindowSize(false); // 拖完再缩窗，不打断原生拖拽
  if (!stage.classList.contains("dragging")) return;
  stage.classList.remove("dragging");
  stage.classList.remove("dropped");
  void stage.offsetWidth;
  stage.classList.add("dropped");
  say("啊…！放下啦…", 1800);
  setTimeout(() => stage.classList.remove("dropped"), 600);
}
/* 命中检测：舞台是 220x228 的透明大框，吉伊本体只占中间一小块，
   以前点舞台任意透明处都会弹面板。按姿势图的 alpha 通道判断，
   真的点到吉伊身上（容忍几像素边缘）才算点击/拖动。 */
const hitCanvas = document.createElement("canvas");
function petHit(clientX, clientY) {
  const r = petImg.getBoundingClientRect();
  if (!r.width || clientX < r.left - 4 || clientX > r.right + 4 ||
      clientY < r.top - 4 || clientY > r.bottom + 4) return false;
  try {
    if (!petImg.complete || !petImg.naturalWidth) return true;
    if (hitCanvas.dataset.src !== petImg.src) {
      hitCanvas.width = 260;
      hitCanvas.height = Math.max(1, Math.round(260 * petImg.naturalHeight / petImg.naturalWidth));
      hitCanvas.getContext("2d", { willReadFrequently: true })
        .drawImage(petImg, 0, 0, hitCanvas.width, hitCanvas.height);
      hitCanvas.dataset.src = petImg.src;
    }
    const x = Math.round((clientX - r.left) / r.width * hitCanvas.width);
    const y = Math.round((clientY - r.top) / r.height * hitCanvas.height);
    const ctx = hitCanvas.getContext("2d", { willReadFrequently: true });
    const d = ctx.getImageData(Math.max(0, x - 2), Math.max(0, y - 2), 5, 5).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 24) return true;
    return false;
  } catch (err) { return true; }
}
stage.addEventListener("mousedown", (e) => {
  if (!petHit(e.clientX, e.clientY)) return; // 点在透明处：什么都不做
  downAt = { x: e.screenX, y: e.screenY, cx: e.clientX, cy: e.clientY, t: Date.now(), dragged: false };
});
window.addEventListener("mousemove", (e) => {
  if (!downAt) return;
  if (!downAt.dragged && Math.hypot(e.screenX - downAt.x, e.screenY - downAt.y) > 5) {
    downAt.dragged = true;
    pokeActivity();
    windowDragActive = true; // 先标记拖拽，关面板的缩窗延迟到松手
    showPanel(null);
    stage.classList.add("dragging");
    say("呜哇…飞起来了…", 1600);
    if (TAURI && TAURI.window) {
      TAURI.window.getCurrentWindow().startDragging().catch(() => {});
    }
  }
  if (downAt.dragged && !TAURI) {
    // 浏览器预览：手动移动舞台，位置记在 localStorage
    const dx = e.clientX - downAt.cx, dy = e.clientY - downAt.cy;
    const base = store.get("preview-drag", { x: 0, y: 0 });
    const nx = Math.max(-260, Math.min(260, base.x + dx));
    const ny = Math.max(-420, Math.min(0, base.y + dy));
    stage.style.setProperty("--drag-x", nx + "px");
    stage.style.setProperty("--drag-y", ny + "px");
    downAt.previewPos = { x: nx, y: ny };
  }
});
window.addEventListener("mouseup", () => {
  if (!downAt) return;
  const wasDrag = downAt.dragged;
  if (wasDrag && downAt.previewPos) store.set("preview-drag", downAt.previewPos);
  downAt = null;
  clearTimeout(dropFallback);
  if (wasDrag) { endDrag(); return; }
  pokeActivity();
  stage.classList.remove("poked");
  void stage.offsetWidth;
  stage.classList.add("poked");
  if (state === "sleep") {
    setState("idle", { say: false });
    say("嗯…{称呼}叫吉伊了…？");
  } else {
    sayKind("poke"); playSound("pop"); progressTask("poke");
  }
  togglePanel("menu");
});

/* ---------------- 面板管理 + 动态窗口尺寸 ----------------
   面板没打开时窗口只包住吉伊（透明区域不挡下面 app 的点击，如调声音），
   点开菜单先把窗口扩到面板大小再显示面板；关闭先隐藏面板再缩回。 */
const panels = ["menu", "memo", "pomo", "feed", "settings"];
let panelName = null;
let winLogical = { w: 264, h: 274 }; // 当前窗口逻辑尺寸（算位置锚点用）
let winSyncKey = "";
let windowDragActive = false;
let pendingCollapse = false;
function collapsedSize() {
  const s = settings.size;
  return { w: Math.round(Math.max(264, 150 * s + 100)), h: Math.round(Math.max(264, 150 * s + 124)) };
}
function syncWindowSize(expanded) {
  if (!invoke) return Promise.resolve();
  const key = expanded ? "open" : "closed:" + settings.size;
  if (key === winSyncKey) return Promise.resolve();
  if (!expanded && windowDragActive) { pendingCollapse = true; return Promise.resolve(); }
  pendingCollapse = false;
  winSyncKey = key;
  winLogical = expanded ? { w: 400, h: 720 } : collapsedSize();
  return invoke("set_panel_expanded", { expanded, scale: settings.size })
    .catch(() => { winSyncKey = ""; });
}
let panelSeq = 0;
function setPanelHidden(p, hidden) {
  const el = $("#" + p);
  el.hidden = hidden;
  // hidden 面板 display:none 完全不渲染；inert 再挡一层焦点/点击
  if (hidden) el.setAttribute("inert", ""); else el.removeAttribute("inert");
  el.setAttribute("aria-hidden", hidden ? "true" : "false");
}
function nextFrames(n) {
  return new Promise((resolve) => {
    const step = () => { if (--n <= 0) resolve(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}
/* 等原生窗口真的扩到目标尺寸（resize 事件），超时兜底，避免扩窗
   backing store 还没画好就显示面板、整窗闪一下白。 */
function waitViewport(w, h, timeout) {
  return new Promise((resolve) => {
    if (window.innerWidth >= w - 2 && window.innerHeight >= h - 2) return resolve();
    const timer = setTimeout(done, timeout || 180);
    function done() { clearTimeout(timer); window.removeEventListener("resize", check); resolve(); }
    function check() { if (window.innerWidth >= w - 2 && window.innerHeight >= h - 2) done(); }
    window.addEventListener("resize", check);
  });
}
function showPanel(name) {
  const seq = ++panelSeq;
  const wasOpen = !!panelName;
  panelName = name;
  if (name) bubble.classList.remove("show");
  if (name && !wasOpen && invoke) {
    // 先扩窗（此时面板仍 display:none，窗口 backing 透明），
    // 扩窗到位后再显示面板，避免扩出来的区域先白一下。
    panels.forEach((p) => setPanelHidden(p, true));
    syncWindowSize(true)
      .then(() => waitViewport(400, 720))
      .then(() => nextFrames(1))
      .then(() => { if (seq === panelSeq && panelName === name) setPanelHidden(name, false); });
    return;
  }
  panels.forEach((p) => setPanelHidden(p, p !== name));
  if (!name) {
    // 关闭立刻隐藏面板（不淡出，避免和下个面板叠重影），
    // 稍等一帧再缩窗；期间又点开则 seq 变化，取消这次缩窗。
    setTimeout(() => { if (seq === panelSeq && !panelName) syncWindowSize(false); }, 40);
  }
}
/* 启动空闲时只预解码面板图片。不要提前渲染商城/衣柜/房间/聊天：
   隐藏面板 display:none 后内容在点开时才渲染（showGameView 已按需
   render），预渲染只会白占内存和合成。 */
function prewarmPanels() {
  const run = () => {
    document.querySelectorAll(".panel img").forEach((img) => { if (img.decode) img.decode().catch(() => {}); });
  };
  if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 1200 });
  else setTimeout(run, 350);
}
function togglePanel(name) {
  showPanel(panelName === name ? null : name);
}
document.querySelectorAll("[data-close]").forEach((b) =>
  b.addEventListener("click", () => showPanel(null)));
document.querySelectorAll("[data-back]").forEach((b) =>
  b.addEventListener("click", () => showPanel("menu")));
document.querySelectorAll("[data-open]").forEach((b) =>
  b.addEventListener("click", () => { pokeActivity(); if (b.dataset.open === "feed") { showGameView("main"); renderFeed(); } showPanel(b.dataset.open); }));

/* 点播动作 */
document.querySelectorAll("[data-act]").forEach((b) =>
  b.addEventListener("click", () => {
    pokeActivity();
    const act = b.dataset.act;
    manualUntil = Date.now() + (act === "sleep" ? 26000 : 9000);
    if (act === "typing") {
      setState("typing");
      let n = 0;
      const iv = setInterval(() => {
        onKeyActivity();
        if (++n > 14) clearInterval(iv);
      }, 380);
    } else {
      setState(act, { duration: act === "sleep" ? 25000 : 8000 });
      if (act === "sing") progressTask("sing");
    }
    showPanel(null);
  }));

/* 快捷打开：只显示已填写的；新用户默认全空，去设置里填名称和应用路径 */
function renderQuickLinks() {
  const box = $("#quick-links");
  box.innerHTML = "";
  const filled = settings.links.filter((link) => link.name || link.path);
  if (!filled.length) {
    const btn = document.createElement("button");
    btn.className = "chip";
    btn.textContent = "去设置里添加";
    btn.addEventListener("click", () => showPanel("settings"));
    box.appendChild(btn);
    return;
  }
  filled.forEach((link) => {
    const btn = document.createElement("button");
    btn.className = "chip";
    btn.textContent = link.name || link.path.split("/").pop().replace(/\.app$/i, "");
    btn.addEventListener("click", () => openApp(link));
    box.appendChild(btn);
  });
}
function openApp(link) {
  if (!link.path && !link.name) { say("那个…还没填呢，去设置里填名称和应用路径…"); return; }
  if (invoke) {
    // 只填了名称没填路径时，按名称找 app（/Applications、~/Applications、open -a）
    const path = link.path || ("/Applications/" + link.name + ".app");
    const apps = (link.apps && link.apps.length) ? link.apps : (link.name ? [link.name] : []);
    invoke("open_app", { path, apps })
      .then(() => say("嗯…打开" + (link.name || "应用") + "啦"))
      .catch(() => say("呜…找不到这个应用，去设置里填对名称或 app 路径…", 4200));
  } else {
    say("那个…预览里打不开电脑应用哦");
  }
}

/* ---------------- 备忘录 ---------------- */
let memos = store.get("memos", []);
function fmtDiaryDate(ts) {
  const d = new Date(ts);
  const wk = "日一二三四五六"[d.getDay()];
  return d.getFullYear() + " 年 " + (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · 星期" + wk;
}
function fmtDiaryTime(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
function renderMemos() {
  $("#diary-today").textContent = fmtDiaryDate(Date.now());
  const list = $("#memo-list");
  list.innerHTML = "";
  $("#memo-empty").hidden = memos.length > 0;
  memos.forEach((memo, i) => {
    const li = document.createElement("li");
    li.className = "diary-entry";
    const head = document.createElement("div");
    head.className = "diary-entry-head";
    const when = document.createElement("span");
    when.className = "diary-when";
    const _d = new Date(memo.at || Date.now());
    when.textContent = (_d.getMonth() + 1) + "月" + _d.getDate() + "日 " + fmtDiaryTime(memo.at || Date.now());
    const del = document.createElement("button");
    del.className = "memo-del";
    del.textContent = "×";
    del.title = "删掉这一页";
    del.addEventListener("click", () => {
      memos.splice(i, 1);
      store.set("memos", memos);
      renderMemos();
    });
    head.append(when, del);
    const txt = document.createElement("p");
    txt.className = "txt";
    txt.textContent = memo.text;
    li.append(head, txt);
    list.appendChild(li);
  });
}
function addMemo() {
  const input = $("#memo-input");
  const text = input.value.trim();
  if (!text) return;
  memos.unshift({ text, at: Date.now() });
  store.set("memos", memos);
  input.value = "";
  renderMemos();
  progressTask("diary");
  say("嗯…记在日记里啦");
}
$("#memo-add-btn").addEventListener("click", addMemo);
$("#memo-input").addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) addMemo();
});

/* ---------------- 时钟：番茄 / 计时 / 定时 ---------------- */
const clock = { mode: "pomo" }; // pomo | stopwatch | timer
const pomo = { total: settings.pomoMins * 60, left: settings.pomoMins * 60, running: false, phase: "focus", timer: null };
const stopwatch = { elapsed: 0, running: false, timer: null, startedAt: 0 };
const countdown = { total: settings.timerMins * 60, left: settings.timerMins * 60, running: false, timer: null };
const RING_C = 314.2;
function fmt(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m).padStart(2, "0")) + ":" + String(s).padStart(2, "0");
}
function renderClock() {
  let time, phase, frac, startLabel, badgeOn = false;
  if (clock.mode === "pomo") {
    time = fmt(pomo.left); frac = pomo.total ? pomo.left / pomo.total : 1;
    phase = pomo.running ? (pomo.phase === "focus" ? "专注中…吉伊陪着" : "休息中…伸个懒腰")
      : (pomo.phase === "focus" ? "专注" : "休息一下吧…");
    startLabel = pomo.running ? "暂停" : (pomo.left < pomo.total ? "继续" : "开始专注");
    badgeOn = pomo.running;
  } else if (clock.mode === "stopwatch") {
    time = fmt(stopwatch.elapsed); frac = (stopwatch.elapsed % 60) / 60;
    phase = stopwatch.running ? "计时中…" : "按下开始计时…";
    startLabel = stopwatch.running ? "暂停" : (stopwatch.elapsed ? "继续" : "开始计时");
    badgeOn = stopwatch.running;
  } else {
    time = fmt(countdown.left); frac = countdown.total ? countdown.left / countdown.total : 1;
    phase = countdown.running ? "定时中…吉伊盯着呢" : "定个时间吧…";
    startLabel = countdown.running ? "暂停" : (countdown.left < countdown.total ? "继续" : "开始定时");
    badgeOn = countdown.running;
  }
  $("#pomo-time").textContent = time;
  $("#pomo-arc").style.strokeDashoffset = String(RING_C * (1 - Math.max(0, Math.min(1, frac))));
  $("#pomo-start").textContent = startLabel;
  const badge = $("#pomo-badge");
  badge.hidden = !badgeOn;
  badge.textContent = time;
  document.querySelectorAll("[data-clock-mode]").forEach((b) =>
    b.classList.toggle("sel", b.dataset.clockMode === clock.mode));
  $("#clock-presets").style.display = clock.mode === "pomo" ? "" : "none";
  $("#rest-wrap").style.display = clock.mode === "pomo" ? "" : "none";
  $("#clock-custom").style.display = clock.mode === "stopwatch" ? "none" : "";
  $("#custom-label").textContent = clock.mode === "pomo" ? "专注" : "定时";
  if (document.activeElement !== $("#custom-min"))
    $("#custom-min").value = clock.mode === "pomo" ? settings.pomoMins : settings.timerMins;
  if (document.activeElement !== $("#rest-min")) $("#rest-min").value = settings.restMins;
}
function pomoTick() {
  pomo.left -= 1;
  if (pomo.left <= 0) {
    clearInterval(pomo.timer);
    pomo.running = false;
    if (pomo.phase === "focus") {
      pomo.phase = "rest";
      pomo.total = pomo.left = settings.restMins * 60;
      progressTask("focus");
      setState("hop", { duration: 5000, say: false });
      sayKind("pomoDone", 5000);
    } else {
      pomo.phase = "focus";
      pomo.total = pomo.left = settings.pomoMins * 60;
      say("嗯…休息好啦…继续吗…？", 5000);
    }
  }
  renderClock();
}
function countdownTick() {
  countdown.left -= 1;
  if (countdown.left <= 0) {
    clearInterval(countdown.timer);
    countdown.running = false;
    countdown.left = countdown.total;
    setState("hop", { duration: 5000, say: false });
    say("啊…！时间到啦，{称呼}", 5000);
  }
  renderClock();
}
$("#pomo-start").addEventListener("click", () => {
  pokeActivity();
  if (clock.mode === "pomo") {
    if (pomo.running) { clearInterval(pomo.timer); pomo.running = false; }
    else {
      pomo.running = true;
      pomo.timer = setInterval(pomoTick, 1000);
      if (pomo.phase === "focus") { manualUntil = Date.now() + 8000; setState("think", { duration: 8000 }); }
    }
  } else if (clock.mode === "stopwatch") {
    if (stopwatch.running) { clearInterval(stopwatch.timer); stopwatch.running = false; }
    else {
      stopwatch.running = true;
      stopwatch.startedAt = Date.now() - stopwatch.elapsed * 1000;
      stopwatch.timer = setInterval(() => {
        stopwatch.elapsed = Math.floor((Date.now() - stopwatch.startedAt) / 1000);
        renderClock();
      }, 250);
    }
  } else {
    if (countdown.running) { clearInterval(countdown.timer); countdown.running = false; }
    else { countdown.running = true; countdown.timer = setInterval(countdownTick, 1000); }
  }
  renderClock();
});
$("#pomo-reset").addEventListener("click", () => {
  if (clock.mode === "pomo") {
    clearInterval(pomo.timer); pomo.running = false; pomo.phase = "focus";
    pomo.total = pomo.left = settings.pomoMins * 60;
  } else if (clock.mode === "stopwatch") {
    clearInterval(stopwatch.timer); stopwatch.running = false; stopwatch.elapsed = 0;
  } else {
    clearInterval(countdown.timer); countdown.running = false;
    countdown.total = countdown.left = settings.timerMins * 60;
  }
  renderClock();
});
document.querySelectorAll("[data-clock-mode]").forEach((b) =>
  b.addEventListener("click", () => { clock.mode = b.dataset.clockMode; renderClock(); }));
document.querySelectorAll("[data-pomo-min]").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("[data-pomo-min]").forEach((x) => x.classList.remove("sel"));
    b.classList.add("sel");
    settings.pomoMins = Number(b.dataset.pomoMin); saveSettings();
    clearInterval(pomo.timer); pomo.running = false; pomo.phase = "focus";
    pomo.total = pomo.left = settings.pomoMins * 60;
    renderClock();
  }));
$("#custom-min").addEventListener("change", (e) => {
  const v = Math.max(1, Math.min(180, Number(e.target.value) || 25));
  e.target.value = v;
  if (clock.mode === "pomo") {
    settings.pomoMins = v; saveSettings();
    document.querySelectorAll("[data-pomo-min]").forEach((x) =>
      x.classList.toggle("sel", Number(x.dataset.pomoMin) === v));
    if (!pomo.running && pomo.phase === "focus") pomo.total = pomo.left = v * 60;
  } else {
    settings.timerMins = v; saveSettings();
    if (!countdown.running) countdown.total = countdown.left = v * 60;
  }
  renderClock();
});
$("#custom-min").addEventListener("keydown", (e) => e.stopPropagation());
$("#rest-min").addEventListener("change", (e) => {
  settings.restMins = Math.max(1, Math.min(60, Number(e.target.value) || 5));
  e.target.value = settings.restMins; saveSettings();
  if (!pomo.running && pomo.phase === "rest") pomo.total = pomo.left = settings.restMins * 60;
  renderClock();
});
$("#rest-min").addEventListener("keydown", (e) => e.stopPropagation());

/* ---------------- 喝水提醒（在时钟板块里，可设置间隔） ---------------- */
let waterTimer = null;
function renderWater() {
  $("#water-toggle").setAttribute("aria-checked", String(settings.water));
  $("#water-state").textContent = settings.water ? "开着 · 吉伊会提醒" : "关着";
  if (document.activeElement !== $("#water-min")) $("#water-min").value = settings.waterMins;
}
function armWater() {
  clearInterval(waterTimer);
  if (!settings.water) return;
  waterTimer = setInterval(() => {
    if (state !== "sleep") sayKind("water", 6000);
  }, settings.waterMins * 60 * 1000);
}
$("#water-toggle").addEventListener("click", () => {
  settings.water = !settings.water;
  saveSettings(); renderWater(); armWater();
  say(settings.water ? "嗯…吉伊会提醒{称呼}喝水的" : "那个…不提醒了哦");
});
$("#water-min").addEventListener("change", (e) => {
  settings.waterMins = Math.max(5, Math.min(240, Number(e.target.value) || 45));
  e.target.value = settings.waterMins; saveSettings(); armWater();
  say("嗯…每 " + settings.waterMins + " 分钟提醒{称呼}");
});
$("#water-min").addEventListener("keydown", (e) => e.stopPropagation());
$("#water-drank").addEventListener("click", () => {
  progressTask("drink");
  say("嗯…{称呼}喝水啦，好棒");
});


/* ---------------- 吉伊小家游戏 ----------------
   食物按吉伊喜好：布丁/寿喜烧/酸奶/甜点（讨厌花椰菜）；商城/衣柜/小家/聊天/陪玩；
   每日 5 任务打卡得食物+金币；库存/金币/家具/衣服/亲密度/任务存 localStorage。
   音效为 WebAudio 合成小音，不使用原动画语音。 */
const svgWrap = (inner) => '<svg viewBox="0 0 48 48">' + inner + "</svg>";
const FOODS = [
  { id: "pudding", name: "布丁", love: 3, fill: 22, price: 18, svg: svgWrap('<path d="M10 20h28l-3.2 15a4 4 0 0 1-3.9 3.2H17.1A4 4 0 0 1 13.2 35z" fill="#fbe3b8" stroke="#e3b978" stroke-width="1.6"/><path d="M10 20c2-4.5 7-6.5 14-6.5S36 15.5 38 20c-4 2.4-8.6 3.4-14 3.4S14 22.4 10 20z" fill="#f6c177"/><circle cx="24" cy="10.5" r="3.6" fill="#e58fab"/><path d="M24 7.5c.8-2 2.4-3 4.4-3.2" fill="none" stroke="#8fb996" stroke-width="1.8" stroke-linecap="round"/>') },
  { id: "sukiyaki", name: "寿喜烧", love: 5, fill: 38, price: 42, svg: svgWrap('<path d="M7 24h34a17 12 0 0 1-34 0z" fill="#8a6a58"/><path d="M7 24h34" stroke="#6f5243" stroke-width="3" stroke-linecap="round"/><ellipse cx="17" cy="21" rx="7" ry="4" fill="#d98a7a"/><ellipse cx="30" cy="20" rx="8" ry="4.5" fill="#e8a58f"/><circle cx="24" cy="17" r="4.6" fill="#fff3d9"/><circle cx="24" cy="17" r="2" fill="#f4b84f"/><path d="M13 15c2-2.4 5-2.6 7-.8M31 13c2.4-1.8 5.4-1.6 7.4.6" fill="none" stroke="#8fb996" stroke-width="2.4" stroke-linecap="round"/>') },
  { id: "yogurt", name: "酸奶", love: 3, fill: 18, price: 16, svg: svgWrap('<path d="M15 15h18l-2 24a4 4 0 0 1-4 3.6h-6A4 4 0 0 1 17 39z" fill="#fff" stroke="#d8e2ea" stroke-width="1.6"/><path d="M15 15c3-3 15-3 18 0-3 2.2-15 2.2-18 0z" fill="#f6c3d1"/><rect x="17.5" y="25" width="13" height="9" rx="3" fill="#fdf1f4"/><circle cx="24" cy="29.5" r="2.7" fill="#e58fab"/><path d="M29 11l5-6" stroke="#bcd6e2" stroke-width="3" stroke-linecap="round"/>') },
  { id: "cake", name: "草莓蛋糕", love: 4, fill: 26, price: 30, svg: svgWrap('<path d="M9 26h30v11a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3z" fill="#fff4ec" stroke="#ecc9b8" stroke-width="1.6"/><path d="M9 26c3 3.4 6 3.4 9 0s6 3.4 9 0 6 3.4 12 0v-4H9z" fill="#f6c3d1"/><path d="M9 33.5h30" stroke="#f2b8c9" stroke-width="3"/><circle cx="24" cy="16" r="5" fill="#ef8fab"/><path d="M24 11.5c.6-2.2 2.2-3.4 4.4-3.8" fill="none" stroke="#8fb996" stroke-width="1.8" stroke-linecap="round"/>') },
  { id: "mochi", name: "麻薯", love: 2, fill: 16, price: 14, svg: svgWrap('<ellipse cx="24" cy="32" rx="15" ry="9.5" fill="#fff" stroke="#e8d8dc" stroke-width="1.6"/><ellipse cx="24" cy="24" rx="11.5" ry="8" fill="#fdf1f4" stroke="#f0d3dc" stroke-width="1.6"/><circle cx="24" cy="15.5" r="4.2" fill="#f6c3d1"/>') },
  { id: "bread", name: "小面包", love: 2, fill: 20, price: 15, svg: svgWrap('<path d="M10 30c-3.4-1.6-5-4.6-4.4-8C6.4 17 12 13.5 24 13.5S41.6 17 42.4 22c.6 3.4-1 6.4-4.4 8v6a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3z" fill="#f3cf9f" stroke="#dfae72" stroke-width="1.6"/><path d="M17 22c1.8 2 4.2 2 6 0M26 22c1.8 2 4.2 2 6 0" fill="none" stroke="#dfae72" stroke-width="2" stroke-linecap="round"/>') },
  { id: "candy", name: "糖果", love: 1, fill: 8, price: 8, svg: svgWrap('<path d="M14 24 6 16v16zM34 24l8-8v16z" fill="#f6c3d1" stroke="#e5a3b8" stroke-width="1.6" stroke-linejoin="round"/><circle cx="24" cy="24" r="10.5" fill="#f9d3de" stroke="#e5a3b8" stroke-width="1.6"/><path d="M18 17.5c2.4 2 4 4.4 4.6 7.4" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>') },
  { id: "milk", name: "牛奶", love: 2, fill: 14, price: 12, svg: svgWrap('<path d="M17 14h14l2.4 24a3 3 0 0 1-3 3.3H17.6a3 3 0 0 1-3-3.3z" fill="#fff" stroke="#d8e2ea" stroke-width="1.6"/><path d="M17 14l3.5-6h7L31 14" fill="#eaf3f7" stroke="#d8e2ea" stroke-width="1.6" stroke-linejoin="round"/><path d="M15.6 26h16.8l.8 8H14.8z" fill="#f6c3d1"/>') },
  { id: "broccoli", name: "花椰菜", love: -2, fill: 10, price: 6, svg: svgWrap('<path d="M21 27h6l-1.2 13h-3.6z" fill="#cfe3c2"/><circle cx="17" cy="21" r="8" fill="#8fbf8a"/><circle cx="29" cy="19" r="9" fill="#7fb578"/><circle cx="23" cy="13" r="8" fill="#9ccb96"/>') }
];
const FURNITURE = [
  { id: "rug", name: "云朵地毯", price: 60, desc: "软软的，踩上去像云。", pos: { left: "34%", bottom: "4%", width: "118px" }, svg: svgWrap('<ellipse cx="24" cy="30" rx="19" ry="10" fill="#fbe9ee" stroke="#efc3d0" stroke-width="1.6"/><ellipse cx="24" cy="29" rx="12" ry="6" fill="#fff"/>') },
  { id: "lamp", name: "小台灯", price: 85, desc: "晚上暖暖的光。", pos: { right: "4%", bottom: "18%", width: "52px" }, svg: svgWrap('<path d="M16 8h16l5 14H11z" fill="#fff3d9" stroke="#e8cf9a" stroke-width="1.6"/><path d="M24 22v13M16 40h16" stroke="#c9a86a" stroke-width="3" stroke-linecap="round"/><circle cx="24" cy="17" r="4" fill="#ffe1a0"/>') },
  { id: "plant", name: "小盆栽", price: 45, desc: "吉伊每天给它浇水。", pos: { left: "4%", bottom: "34%", width: "50px" }, svg: svgWrap('<path d="M15 28h18l-2.5 13h-13z" fill="#e8b7a5"/><path d="M24 28c0-8-4-12-10-13 1 7 4 11 10 13zm0 0c0-9 4-14 11-15-1 8-4 13-11 15zm0 0V12" fill="#93bd96"/>') },
  { id: "cushion", name: "星星抱枕", price: 55, desc: "抱着睡觉刚刚好。", pos: { left: "12%", bottom: "8%", width: "58px" }, svg: svgWrap('<path d="M24 6l5.2 11.6L42 19l-9.4 8.6L35 40 24 33.6 13 40l2.4-12.4L6 19l12.8-1.4z" fill="#f9dfae" stroke="#e8c98a" stroke-width="1.6" stroke-linejoin="round"/><circle cx="20" cy="23" r="1.7" fill="#8a6a58"/><circle cx="28" cy="23" r="1.7" fill="#8a6a58"/><path d="M21 28c1.8 1.6 4.2 1.6 6 0" fill="none" stroke="#8a6a58" stroke-width="1.7" stroke-linecap="round"/>') },
  { id: "bookshelf", name: "小书架", price: 120, desc: "书都整整齐齐的。", pos: { right: "3%", top: "8%", width: "72px" }, svg: svgWrap('<rect x="8" y="7" width="32" height="36" rx="3" fill="#f3e2d2" stroke="#dcbda2" stroke-width="1.6"/><path d="M8 24h32" stroke="#dcbda2" stroke-width="3"/><rect x="12" y="12" width="5" height="11" fill="#f2b8c9"/><rect x="19" y="10" width="5" height="13" fill="#bcd6e2"/><rect x="26" y="13" width="5" height="10" fill="#f4dfae"/><rect x="13" y="29" width="5" height="11" fill="#b7d8b2"/><rect x="20" y="27" width="5" height="13" fill="#e5c3e8"/><circle cx="32" cy="34" r="4.5" fill="#f6c3d1"/>') },
  { id: "poster", name: "音符海报", price: 40, desc: "吉伊唱歌时看着它。", pos: { left: "38%", top: "5%", width: "48px" }, svg: svgWrap('<rect x="11" y="5" width="26" height="36" rx="3" fill="#fff" stroke="#f0d3dc" stroke-width="1.6"/><text x="24" y="27" text-anchor="middle" font-size="19" fill="#e5a3b8">♪</text><path d="M16 34h16" stroke="#f6d7df" stroke-width="3" stroke-linecap="round"/>') },
  { id: "teaset", name: "小茶具", price: 70, desc: "和{称呼}一起喝茶。", pos: { right: "16%", bottom: "6%", width: "62px" }, svg: svgWrap('<path d="M13 22h20a10 8 0 0 1-20 0z" fill="#fff" stroke="#d8e2ea" stroke-width="1.6"/><path d="M33 23c5-1 7 2 5 5-1.4 2.2-4 2.4-6 1.4M17 36h14" fill="none" stroke="#d8e2ea" stroke-width="2.4" stroke-linecap="round"/><path d="M20 15c0-3 2.4-3.4 2.4-6M27 15c0-3 2.4-3.4 2.4-6" fill="none" stroke="#efc3d0" stroke-width="2" stroke-linecap="round"/>') },
  { id: "toybox", name: "玩具箱", price: 75, desc: "玩具都有家啦。", pos: { left: "3%", bottom: "7%", width: "66px" }, svg: svgWrap('<circle cx="17" cy="17" r="7" fill="#f6c3d1"/><circle cx="31" cy="15" r="6" fill="#bcd6e2"/><path d="M8 24h32l-3 17H11z" fill="#f3cf9f" stroke="#dfae72" stroke-width="1.6"/><path d="M8 24h32" stroke="#dfae72" stroke-width="3" stroke-linecap="round"/><circle cx="24" cy="33" r="3.4" fill="#fff"/>') }
];
const CLOTHES = [
  { id: "bow", name: "蕾丝蝴蝶结", price: 50, desc: "三层蕾丝边，中间一颗小珍珠。", svg: svgWrap('<defs><linearGradient id="bw" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fde3ea"/><stop offset=".55" stop-color="#f6c3d1"/><stop offset="1" stop-color="#efa9bd"/></linearGradient></defs><path d="M24 24 7 12c-2 8-2 16 0 24zM24 24l17-12c2 8 2 16 0 24z" fill="url(#bw)" stroke="#e5a3b8" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 16c4 2 8 4 11 7M10 32c4-2 8-4 11-7M38 16c-4 2-8 4-11 7M38 32c-4-2-8-4-11-7" fill="none" stroke="#fff" stroke-width="1.6" stroke-dasharray="2.4 2.2" stroke-linecap="round"/><circle cx="24" cy="24" r="6" fill="#f9d3de" stroke="#e5a3b8"/><circle cx="24" cy="24" r="2.6" fill="#fff"/><circle cx="23" cy="23" r=".9" fill="#f6c3d1"/>'),
    wear: '<svg viewBox="0 0 520 530"><defs><linearGradient id="bww" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffeef3"/><stop offset=".5" stop-color="#f7c9d6"/><stop offset="1" stop-color="#eda3ba"/></linearGradient><linearGradient id="bww2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff7f9"/><stop offset="1" stop-color="#f3b7c9"/></linearGradient></defs><ellipse cx="366" cy="112" rx="58" ry="13" fill="rgba(190,130,150,.18)"/><g transform="translate(366 76) rotate(13)"><path d="M-4 8C-24 26-34 48-36 74l22-9 10 15c4-24 6-47 4-72zM8 8c18 20 26 42 26 68l-20-10-11 14C1 56-1 32 8 8z" fill="url(#bww2)" stroke="#e3a0b5" stroke-width="3.5" stroke-linejoin="round"/><path d="M0 0C-30-30-58-38-74-28c-10 22-8 48 4 66C-48 42-22 24 0 8zM0 0c30-30 58-38 74-28 10 22 8 48-4 66C48 42 22 24 0 8z" fill="url(#bww)" stroke="#df97ae" stroke-width="4" stroke-linejoin="round"/><path d="M-62-20c14 6 28 15 40 26M-58 28c13-8 26-17 38-27M62-20C48-14 34-5 22 6M58 28C45 20 32 11 20 1" fill="none" stroke="rgba(255,255,255,.85)" stroke-width="4" stroke-dasharray="7 6" stroke-linecap="round"/><path d="M-48-8c12 3 24 8 34 15M48-8c-12 3-24 8-34 15" fill="none" stroke="rgba(205,125,150,.35)" stroke-width="5" stroke-linecap="round"/><circle cx="-70" cy="-24" r="5" fill="#fff"/><circle cx="-66" cy="34" r="5" fill="#fff"/><circle cx="70" cy="-24" r="5" fill="#fff"/><circle cx="66" cy="34" r="5" fill="#fff"/><rect x="-17" y="-15" width="34" height="34" rx="13" fill="#f9d7e0" stroke="#df97ae" stroke-width="3.5"/><circle r="8.5" fill="#fff"/><circle cx="-3" cy="-3" r="2.8" fill="#f6c3d1"/><circle cx="-25" cy="14" r="4.5" fill="#fff"/><circle cx="25" cy="14" r="4.5" fill="#fff"/></g></svg>' },
  { id: "scarf", name: "格纹奶油围巾", price: 65, desc: "细格纹加流苏，冬天不冷啦。", svg: svgWrap('<defs><linearGradient id="sc" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdf0cd"/><stop offset="1" stop-color="#f4dfae"/></linearGradient></defs><path d="M9 16c10 7 20 7 30 0l-2 11c-9 5-17 5-26 0z" fill="url(#sc)" stroke="#e0c48d" stroke-width="1.5"/><path d="M15 18v9M24 21v8M33 18v9M11 22c9 5 17 5 26 0" stroke="#e8b7a5" stroke-width="1.5"/><path d="M30 25l5 16h-11l-2-13z" fill="url(#sc)" stroke="#e0c48d" stroke-width="1.5"/><path d="M25 41v4M29 41v4M33 41v4" stroke="#e0c48d" stroke-width="1.8" stroke-linecap="round"/>'),
    wear: '<svg viewBox="0 0 520 530"><defs><linearGradient id="scw" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff6dc"/><stop offset=".55" stop-color="#fbe7bb"/><stop offset="1" stop-color="#f2d49c"/></linearGradient><clipPath id="scclip"><path d="M118 292c44 30 92 44 142 44s98-14 142-44l-10 58c-40 24-84 36-132 36s-92-12-132-36z"/><path d="M318 356l34 86c-22 8-46 8-68 0l-8-74z"/></clipPath></defs><ellipse cx="260" cy="398" rx="132" ry="18" fill="rgba(180,145,105,.16)"/><path d="M118 292c44 30 92 44 142 44s98-14 142-44l-10 58c-40 24-84 36-132 36s-92-12-132-36z" fill="url(#scw)" stroke="#dcb87e" stroke-width="4" stroke-linejoin="round"/><path d="M318 356l34 86c-22 8-46 8-68 0l-8-74z" fill="url(#scw)" stroke="#dcb87e" stroke-width="4" stroke-linejoin="round"/><g clip-path="url(#scclip)" stroke-width="7" opacity=".55"><path d="M150 282v118M205 300v100M260 308v96M315 300v142M370 282v118" stroke="#eec9b8"/><path d="M105 322c100 42 210 42 310 0M105 356c100 42 210 42 310 0M270 402h96M270 428h96" stroke="#e8aebd" fill="none"/></g><path d="M132 310c82 40 174 40 256 0" fill="none" stroke="rgba(255,255,255,.8)" stroke-width="6" stroke-linecap="round"/><path d="M286 364c18 10 38 10 58 0" fill="none" stroke="rgba(190,150,95,.4)" stroke-width="6" stroke-linecap="round"/><g stroke="#dcb87e" stroke-width="5" stroke-linecap="round"><path d="M292 442v17M308 446v17M324 446v17M340 442v17"/></g><circle cx="318" cy="366" r="17" fill="#fdf0cd" stroke="#dcb87e" stroke-width="4"/><path d="M306 358c8 6 16 6 24 0" fill="none" stroke="#e8aebd" stroke-width="5" stroke-linecap="round"/></svg>' },
  { id: "nightcap", name: "星星睡帽", price: 60, desc: "帽尖一颗星星，盖毯子睡时戴。", svg: svgWrap('<defs><linearGradient id="nc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d9eaf2"/><stop offset="1" stop-color="#a9c9dc"/></linearGradient></defs><path d="M10 34c2-17 13-26 25-26 10 0 17 6 20 15l-9 2c-2-6-6-9-11-9-7 0-12 5-14 13z" fill="url(#nc)" stroke="#93b8c9" stroke-width="1.5"/><path d="M18 22l1.6 3.6L23 27l-3.4 1.4L18 32l-1.6-3.6L13 27l3.4-1.4zM32 15l1.2 2.8 2.8 1.2-2.8 1.2L32 23l-1.2-2.8L28 19l2.8-1.2z" fill="#fff3c4"/><path d="M8 34h32v7H8z" fill="#fff" stroke="#d8e2ea" stroke-width="1.5"/><path d="M12 37.5h24" stroke="#f6c3d1" stroke-width="1.6" stroke-dasharray="3 2.4"/><path d="M45 19l1.8 4 4.2.6-3 3 .8 4.4-3.8-2-3.8 2 .8-4.4-3-3 4.2-.6z" fill="#f9dfae" stroke="#e8c98a"/>'),
    wear: '<svg viewBox="0 0 520 530"><defs><linearGradient id="ncw" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e3f0f6"/><stop offset=".55" stop-color="#bcd9e8"/><stop offset="1" stop-color="#93bcd2"/></linearGradient></defs><path d="M112 142c8-72 62-122 142-128 58-4 104 24 132 72l42 34c10 9 4 26-9 28l-58 8c-16-38-48-60-92-62-58-3-104 28-126 74z" fill="url(#ncw)" stroke="#87aec2" stroke-width="4" stroke-linejoin="round"/><path d="M150 96c26-34 62-54 106-56M176 126c22-30 54-48 94-50" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="7" stroke-linecap="round"/><path d="M196 52l6 15 16 2-12 11 3 16-13-8-13 8 3-16-12-11 16-2zM292 34l5 12 13 2-10 9 3 13-11-7-11 7 3-13-10-9 13-2zM338 84l4 10 11 1-8 8 2 11-9-6-9 6 2-11-8-8 11-1z" fill="#fff0bd" stroke="#e6c87e" stroke-width="2.5" stroke-linejoin="round"/><path d="M238 78c10-12 28-12 36 0-12 4-24 4-36 0z" fill="#fff7d6"/><rect x="100" y="132" width="322" height="48" rx="24" fill="#fff" stroke="#d5e2ea" stroke-width="4"/><path d="M128 140v32M162 140v32M196 140v32M230 140v32M264 140v32M298 140v32M332 140v32M366 140v32M396 140v32" stroke="#e3edf2" stroke-width="6" stroke-linecap="round"/><path d="M118 156h286" stroke="#f2b8c9" stroke-width="5" stroke-dasharray="11 9" stroke-linecap="round"/><circle cx="428" cy="142" r="25" fill="#fff" stroke="#d5e2ea" stroke-width="4"/><path d="M414 130c8-7 20-7 28 0M412 146c10 7 22 7 32 0" fill="none" stroke="#e8f0f4" stroke-width="5" stroke-linecap="round"/></svg>' },
  { id: "sweater", name: "针织粉毛衣", price: 110, desc: "一针一线织的，胸口有小爱心。", svg: svgWrap('<defs><linearGradient id="sw" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f9d3de"/><stop offset="1" stop-color="#efa9bd"/></linearGradient></defs><path d="M17 10h14l10 8-6 8v15H13V26l-6-8z" fill="url(#sw)" stroke="#e5a3b8" stroke-width="1.5" stroke-linejoin="round"/><path d="M16 17l3 3 3-3 3 3 3-3 3 3M16 24l3 3 3-3 3 3 3-3 3 3" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M24 35c-4-3-7-5-7-8 0-2 3-3 4-1l3 3 3-3c1-2 4-1 4 1 0 3-3 5-7 8z" fill="#fff"/><path d="M13 38h22M18 10c1.8 3.4 10.2 3.4 12 0" fill="none" stroke="#fff" stroke-width="2.2"/>'),
    wear: '<svg viewBox="0 0 520 530"><defs><linearGradient id="sww" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbdbe3"/><stop offset=".55" stop-color="#f4bccd"/><stop offset="1" stop-color="#e99fb4"/></linearGradient><clipPath id="swclip"><path d="M150 306c34 22 70 32 110 32s76-10 110-32l42 34-28 42 14 78c-86 26-190 26-276 0l14-78-28-42z"/></clipPath></defs><ellipse cx="260" cy="472" rx="138" ry="17" fill="rgba(190,120,140,.16)"/><path d="M150 306c34 22 70 32 110 32s76-10 110-32l42 34-28 42 14 78c-86 26-190 26-276 0l14-78-28-42z" fill="url(#sww)" stroke="#dd93aa" stroke-width="4" stroke-linejoin="round"/><g clip-path="url(#swclip)"><path d="M118 372l24 20 24-20 24 20 24-20 24 20 24-20 24 20 24-20 24 20 24-20 24 20 24-20M118 404l24 20 24-20 24 20 24-20 24 20 24-20 24 20 24-20 24 20 24-20 24 20 24-20" fill="none" stroke="rgba(255,255,255,.62)" stroke-width="6" stroke-linejoin="round"/><path d="M140 330c-8 42-8 84 2 126M380 330c8 42 8 84-2 126" fill="none" stroke="rgba(205,125,150,.28)" stroke-width="9" stroke-linecap="round"/></g><path d="M196 310c18 16 40 24 64 24s46-8 64-24l-10 26c-34 16-74 16-108 0z" fill="#fff" stroke="#eec3d0" stroke-width="3.5"/><path d="M216 322v12M240 330v12M264 332v12M288 330v12M310 322v12" stroke="#f2cfda" stroke-width="5" stroke-linecap="round"/><path d="M108 340l36 42M412 340l-36 42" stroke="#fff" stroke-width="15" stroke-linecap="round"/><path d="M126 448c88 24 180 24 268 0l4 14c-90 25-186 25-276 0z" fill="#fff" opacity=".92"/><path d="M150 452v12M190 460v12M230 464v12M270 464v12M310 460v12M350 452v12" stroke="#f2cfda" stroke-width="6" stroke-linecap="round"/><path d="M260 438c-26-19-44-33-44-52 0-13 19-19 29-7l15 16 15-16c10-12 29-6 29 7 0 19-18 33-44 52z" fill="#fff" stroke="#eec3d0" stroke-width="3"/><path d="M232 398c8-7 18-6 24 2M264 400c6-8 16-9 24-2" fill="none" stroke="#f6c3d1" stroke-width="4" stroke-dasharray="6 5" stroke-linecap="round"/></svg>' },
  { id: "starclip", name: "珍珠星星发夹", price: 35, desc: "星星边上缀着小珍珠。", svg: svgWrap('<defs><radialGradient id="st" cx=".4" cy=".35" r=".9"><stop offset="0" stop-color="#fff3c4"/><stop offset="1" stop-color="#f4cf7d"/></radialGradient></defs><path d="M24 6l5.4 12L42 19.6l-9.4 8.6L35.4 41 24 34.6 12.6 41l2.8-12.8L6 19.6 18.6 18z" fill="url(#st)" stroke="#e0b95e" stroke-width="1.5" stroke-linejoin="round"/><circle cx="19" cy="20" r="2" fill="#fff"/><circle cx="29" cy="25" r="1.7" fill="#fff"/><circle cx="24" cy="31" r="1.5" fill="#fff"/><circle cx="20" cy="18" r="1" fill="#f6c3d1"/>'),
    wear: '<svg viewBox="0 0 520 530"><defs><radialGradient id="stw" cx=".38" cy=".3" r=".95"><stop offset="0" stop-color="#fff8d8"/><stop offset=".55" stop-color="#fbe3a1"/><stop offset="1" stop-color="#eec26e"/></radialGradient></defs><ellipse cx="158" cy="132" rx="46" ry="10" fill="rgba(190,155,90,.18)"/><path d="M158 42l17 38 41 5-30 28 8 41-36-21-36 21 8-41-30-28 41-5z" fill="url(#stw)" stroke="#dda94f" stroke-width="4" stroke-linejoin="round"/><path d="M158 42v69M100 85l58 26 58-26M122 154l36-43 36 43" fill="none" stroke="rgba(255,255,255,.65)" stroke-width="4" stroke-linejoin="round"/><circle cx="146" cy="82" r="7" fill="#fff"/><circle cx="172" cy="104" r="6" fill="#fff"/><circle cx="152" cy="122" r="5" fill="#fff"/><circle cx="143" cy="78" r="2.6" fill="#f6c3d1"/><path d="M112 128c14 16 32 24 52 22" fill="none" stroke="#e8c98a" stroke-width="4" stroke-dasharray="2 9" stroke-linecap="round"/><circle cx="112" cy="128" r="6" fill="#fff" stroke="#ecd9ae" stroke-width="2.5"/><circle cx="138" cy="144" r="5.5" fill="#fff" stroke="#ecd9ae" stroke-width="2.5"/><circle cx="164" cy="150" r="5" fill="#fff" stroke="#ecd9ae" stroke-width="2.5"/></svg>' },
  { id: "apron", name: "蕾丝小围裙", price: 80, desc: "口袋上绣着小草莓，帮{称呼}做饭。", svg: svgWrap('<defs><linearGradient id="ap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#fdf0f3"/></linearGradient></defs><path d="M17 8h14l4 12 3 21H10l3-21z" fill="url(#ap)" stroke="#eec3d0" stroke-width="1.5"/><path d="M12 24h24" stroke="#f6c3d1" stroke-width="3"/><path d="M11 38c3 2.4 5 2.4 7 0s4 2.4 6 0 4 2.4 6 0 4 2.4 7 0" fill="none" stroke="#f0cbd5" stroke-width="1.8"/><rect x="18" y="29" width="12" height="9" rx="2.5" fill="#fdf1f4" stroke="#f0cbd5"/><circle cx="24" cy="33.5" r="2.6" fill="#ef8fab"/><path d="M24 31c.4-1.4 1.4-2.2 2.8-2.4" fill="none" stroke="#8fb996" stroke-width="1.4"/><circle cx="20" cy="13" r="1.5" fill="#f6c3d1"/><circle cx="28" cy="13" r="1.5" fill="#f6c3d1"/>'),
    wear: '<svg viewBox="0 0 520 530"><defs><linearGradient id="apw" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#fff7f9"/><stop offset="1" stop-color="#fbe9ee"/></linearGradient></defs><ellipse cx="260" cy="470" rx="122" ry="16" fill="rgba(190,140,155,.15)"/><path d="M198 300c-2-13 2-24 11-32M322 300c2-13-2-24-11-32" fill="none" stroke="#eec3d0" stroke-width="10" stroke-linecap="round"/><circle cx="212" cy="268" r="8" fill="#f9d3de" stroke="#e3a0b5" stroke-width="3"/><circle cx="308" cy="268" r="8" fill="#f9d3de" stroke="#e3a0b5" stroke-width="3"/><path d="M182 296h156l34 158c-72 22-152 22-224 0z" fill="url(#apw)" stroke="#e7b7c5" stroke-width="4" stroke-linejoin="round"/><path d="M196 312h128" stroke="#f6d7df" stroke-width="5" stroke-dasharray="10 8" stroke-linecap="round"/><path d="M164 366c64 18 128 18 192 0l6 30c-68 18-136 18-204 0z" fill="#f9d3de"/><path d="M260 382l-42-22c-4 16-2 32 6 46zM260 382l42-22c4 16 2 32-6 46z" fill="#f4bccd" stroke="#e3a0b5" stroke-width="3.5" stroke-linejoin="round"/><circle cx="260" cy="382" r="13" fill="#fff" stroke="#e3a0b5" stroke-width="3.5"/><rect x="216" y="404" width="88" height="56" rx="14" fill="#fff" stroke="#eec3d0" stroke-width="3.5"/><path d="M226 414h68" stroke="#f6d7df" stroke-width="4" stroke-dasharray="8 7" stroke-linecap="round"/><path d="M260 452c-17-12-25-22-25-34 0-9 13-13 20-5l5 6 5-6c7-8 20-4 20 5 0 12-8 22-25 34z" fill="#ef8fab"/><path d="M260 420c2-9 9-15 19-16M260 420c-2-8-8-13-17-14" fill="none" stroke="#8fb996" stroke-width="5" stroke-linecap="round"/><circle cx="250" cy="436" r="2.6" fill="#fff"/><circle cx="268" cy="442" r="2.6" fill="#fff"/><path d="M150 452c18 14 36 14 54 0s36 14 54 0 36 14 54 0 36 14 54 0" fill="none" stroke="#efc3d0" stroke-width="7" stroke-linecap="round"/><circle cx="204" cy="330" r="7" fill="#f6c3d1"/><circle cx="316" cy="330" r="7" fill="#f6c3d1"/></svg>' }
];
const TASK_POOL = [
  { id: "drink", name: "喝三杯水", goal: 3 },
  { id: "meal", name: "按时好好吃饭" },
  { id: "focus", name: "完成一次番茄专注", auto: true },
  { id: "diary", name: "在日记本写一篇", auto: true },
  { id: "poke", name: "摸摸吉伊 3 次", auto: true, goal: 3 },
  { id: "chat", name: "和吉伊聊聊天", auto: true },
  { id: "play", name: "陪吉伊玩一次", auto: true },
  { id: "tidy", name: "整理吉伊窝", auto: true },
  { id: "sing", name: "让吉伊唱首歌", auto: true },
  { id: "stretch", name: "站起来伸个懒腰" },
  { id: "early", name: "今晚早点休息" },
  { id: "feed", name: "喂吉伊吃一次", auto: true }
];
function todayKey() {
  const d = new Date();
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}
function seededPick(seedStr, n) {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
  const rand = () => { h = Math.imul(h ^ (h >>> 15), 2246822519); h ^= h >>> 13; return (h >>> 0) / 4294967296; };
  const pool = TASK_POOL.slice(); const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  return out;
}
let game = store.get("game", null) || {};
game = Object.assign({ date: "", tasks: [], foods: { pudding: 2, yogurt: 1, mochi: 1 }, coins: 80,
  love: 0, satiety: 45, satietyAt: Date.now(), fed: 0, furniture: [], placed: [], clothes: [], wearing: [],
  tidied: {}, chats: [] }, game);
if (!game.foods) game.foods = {};
function saveGame() { store.set("game", game); }
function ensureTodayTasks() {
  const picked = seededPick(todayKey(), 5);
  if (game.date !== todayKey()) {
    game.date = todayKey(); game.tidied = {};
    game.tasks = picked.map((t, i) => ({ id: t.id, done: false, progress: 0,
      reward: FOODS[(i * 2 + 1) % 8].id, coins: 18 + i * 4 }));
    saveGame();
  } else if (!Array.isArray(game.tasks) || game.tasks.length !== 5) {
    const old = {}; (game.tasks || []).forEach((t) => { old[t.id] = t; });
    game.tasks = picked.map((t, i) => old[t.id] || { id: t.id, done: false, progress: 0,
      reward: FOODS[(i * 2 + 1) % 8].id, coins: 18 + i * 4 });
    game.tasks.forEach((t) => { if (!t.coins) t.coins = 20; });
    saveGame();
  }
}
function currentSatiety() {
  const hours = (Date.now() - (game.satietyAt || Date.now())) / 3600000;
  return Math.max(0, Math.min(100, Math.round(game.satiety - hours * 6)));
}
function foodById(id) { return FOODS.find((f) => f.id === id) || FOODS[0]; }
function progressTask(id) {
  ensureTodayTasks();
  const task = game.tasks.find((t) => t.id === id && !t.done);
  if (!task) return;
  const def = TASK_POOL.find((t) => t.id === id);
  task.progress = (task.progress || 0) + 1;
  if (task.progress >= ((def && def.goal) || 1)) {
    task.done = true;
    game.foods[task.reward] = (game.foods[task.reward] || 0) + 1;
    game.coins += task.coins || 20;
    playSound("coin");
    say("啊…！任务完成，得到了" + foodById(task.reward).name + "和金币…", 4200);
    feedBubble("任务完成啦…！", 3200);
  }
  saveGame(); renderFeed();
}

/* WebAudio 可爱合成音 */
let audioCtx = null;
function playSound(kind) {
  if (settings.sound === false) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const t0 = audioCtx.currentTime;
    const notes = { pop: [[660, 0, .09]], coin: [[988, 0, .09], [1319, .08, .14]],
      happy: [[784, 0, .12], [988, .1, .12], [1175, .2, .2]],
      chew: [[392, 0, .07], [330, .16, .07], [392, .32, .07]],
      soft: [[880, 0, .16], [1175, .13, .2]] }[kind] || [[660, 0, .09]];
    notes.forEach(([freq, at, dur]) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.setValueAtTime(freq, t0 + at);
      o.frequency.exponentialRampToValueAtTime(freq * 1.18, t0 + at + dur);
      g.gain.setValueAtTime(0.0001, t0 + at);
      g.gain.exponentialRampToValueAtTime(0.055, t0 + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + at); o.stop(t0 + at + dur + 0.03);
    });
  } catch (e) {}
}

let gameView = "main", shopCat = "food", pickedClothes = null, feeding = false;
function showGameView(name) {
  gameView = name;
  ["main", "shop", "home", "wardrobe", "chat"].forEach((v) => { $("#game-" + v).hidden = v !== name; });
  if (name === "shop") renderShop();
  if (name === "home") renderHome();
  if (name === "wardrobe") renderWardrobe();
  if (name === "chat") renderChat();
  renderFeed();
}
document.querySelectorAll("[data-game-view]").forEach((b) =>
  b.addEventListener("click", () => { playSound("pop"); showGameView(b.dataset.gameView); }));
document.querySelectorAll("[data-game-action]").forEach((b) =>
  b.addEventListener("click", () => {
    playSound("pop");
    const drawer = b.dataset.gameAction === "feed" ? $("#food-drawer") : $("#play-drawer");
    const other = b.dataset.gameAction === "feed" ? $("#play-drawer") : $("#food-drawer");
    other.hidden = true; drawer.hidden = !drawer.hidden;
  }));

let tryOnId = null;
let currentFeedPose = "idle";
/* 穿戴锚点：每张姿势图里身体位置不同（蹦跳/陪玩整体右移下移，
   睡觉横躺、敲键盘头更低），衣服按姿势平移/缩放/旋转贴合，
   而不是固定在待机坐标。x/y 单位为 520x530 画布像素，容器本身
   在 pet-wrap 内随动作与 --pet-scale 一起动，所以尺寸变化也自适应。 */
const OUTFIT_POSE = {
  idle:  { x: 0,   y: 0,  s: 1,    r: 0 },
  sing:  { x: 0,   y: 2,  s: 1,    r: 0 },
  eat:   { x: 0,   y: 0,  s: 1,    r: 0 },
  heart: { x: 0,   y: 0,  s: 1,    r: 0 },
  smile: { x: 10,  y: 0,  s: 1.01, r: 0 },
  think: { x: -7,  y: 5,  s: .99,  r: -3 },
  hop:   { x: 53,  y: 21, s: .98,  r: 0 },
  play:  { x: 48,  y: 21, s: .98,  r: 0 },
  typing:{ x: 0,   y: 13, s: .97,  r: 0, hide: ["sweater", "apron"] },
  sleep: { x: -148,y: 94, s: .8,   r: -16, hide: ["scarf", "sweater", "apron"] }
};
const OUTFIT_ITEM_POSE = {
  typing: { scarf: { y: 8, s: .88 }, bow: { y: 6 }, nightcap: { y: 8 }, starclip: { y: 6 } },
  sleep:  { nightcap: { x: 84, y: -8, s: 1.0, r: 8 }, bow: { x: 8, y: -4 }, starclip: { x: 4, y: -2 } },
  hop:    { scarf: { r: -2 }, sweater: { y: 3 }, apron: { y: 3 } }
};
function outfitAnchor(id, pose) {
  const base = OUTFIT_POSE[pose] || OUTFIT_POSE.idle;
  const extra = (OUTFIT_ITEM_POSE[pose] || {})[id] || {};
  return {
    x: base.x + (extra.x || 0), y: base.y + (extra.y || 0),
    s: base.s * (extra.s || 1), r: base.r + (extra.r || 0),
    hide: !!(base.hide && base.hide.includes(id))
  };
}
function outfitHtml(ids, pose) {
  pose = pose || "idle";
  return ids.map((id) => {
    const item = CLOTHES.find((c) => c.id === id);
    if (!item || !item.wear) return "";
    const a = outfitAnchor(id, pose);
    if (a.hide) return "";
    const style = "transform:translate(" + (a.x / 5.2).toFixed(2) + "%," + (a.y / 5.3).toFixed(2) +
      "%) rotate(" + a.r + "deg) scale(" + a.s + ")";
    return item.wear.replace("<svg ", '<svg class="wear-layer" data-cloth="' + id + '" style="' + style + '" ');
  }).join("");
}
function renderOutfit(ids) {
  ids = ids || game.wearing;
  $("#pet-outfit").innerHTML = outfitHtml(ids, state);
  $("#feed-outfit").innerHTML = outfitHtml(ids, currentFeedPose);
}
function setFeedPose(pet, src, pose) {
  currentFeedPose = pose || "idle";
  pet.src = src;
  renderOutfit(tryOnId ? Array.from(new Set(game.wearing.concat(tryOnId))) : game.wearing);
}
function renderDecorInto(box, interactive) {
  box.innerHTML = "";
  game.placed.forEach((id) => {
    const item = FURNITURE.find((f) => f.id === id);
    if (!item) return;
    const el = document.createElement(interactive ? "button" : "div");
    el.className = "decor-item"; el.innerHTML = item.svg; el.title = item.name;
    Object.assign(el.style, item.pos);
    if (interactive) el.addEventListener("click", () => {
      document.querySelectorAll(".decor-item.zoomed").forEach((x) => x.classList.remove("zoomed"));
      el.classList.add("zoomed"); playSound("pop");
      $("#home-detail").innerHTML = "<b>" + item.name + "</b><span>" + withTitle(item.desc) + "</span>" +
        '<div class="row-btns"><button class="ghost-btn" id="unplace-btn">收起来</button></div>';
      $("#unplace-btn").addEventListener("click", () => {
        game.placed = game.placed.filter((x) => x !== id); saveGame(); renderHome(); renderFeed();
      });
    });
    box.appendChild(el);
  });
}
function renderMess() {
  document.querySelectorAll("[data-tidy]").forEach((el) => {
    el.classList.toggle("tidied", !!game.tidied[el.dataset.tidy]);
  });
}
document.querySelectorAll("[data-tidy]").forEach((el) =>
  el.addEventListener("click", () => {
    if (game.tidied[el.dataset.tidy]) return;
    game.tidied[el.dataset.tidy] = true;
    game.coins += 8; game.love += 1; saveGame();
    playSound("happy"); spawnHearts(3);
    feedBubble(el.dataset.tidy === "books" ? "书收好啦…！" : "玩具回家啦…！");
    renderMess(); progressTask("tidy"); renderFeed();
  }));

function renderFeed() {
  ensureTodayTasks();
  $("#coin-count").textContent = game.coins;
  $("#feed-love").textContent = game.love;
  $("#love-level").textContent = game.love >= 120 ? " · 最最亲近" : game.love >= 60 ? " · 很亲近" : game.love >= 25 ? " · 亲近" : "";
  $("#satiety-fill").style.width = currentSatiety() + "%";
  const undone = game.tasks.filter((t) => !t.done).length;
  $("#task-progress").textContent = (5 - undone) + " / 5";
  renderOutfit(); renderMess();
  renderDecorInto($("#room-decor"), false);
  const grid = $("#food-grid"); grid.innerHTML = "";
  FOODS.forEach((food) => {
    const count = game.foods[food.id] || 0;
    const btn = document.createElement("button");
    btn.className = "food-item"; btn.disabled = count <= 0 || feeding;
    btn.innerHTML = food.svg + "<span>" + food.name + "</span><small>" +
      (food.id === "broccoli" ? "吉伊讨厌这个…" : "亲密 +" + food.love) + "</small>" +
      (count ? '<i class="food-count">' + count + "</i>" : "");
    btn.addEventListener("click", () => feedFood(food));
    grid.appendChild(btn);
  });
  const list = $("#task-list"); list.innerHTML = "";
  game.tasks.forEach((task) => {
    const def = TASK_POOL.find((t) => t.id === task.id);
    const li = document.createElement("li");
    li.className = "task-item" + (task.done ? " done" : "");
    const name = document.createElement("span"); name.className = "task-name";
    name.textContent = def.name + (def.goal && !task.done ? "（" + (task.progress || 0) + "/" + def.goal + "）" : "");
    const reward = document.createElement("span"); reward.className = "task-reward";
    reward.textContent = foodById(task.reward).name + " + " + (task.coins || 20) + "币";
    li.append(name, reward);
    if (task.done) {
      const mark = document.createElement("span"); mark.className = "task-done-mark"; mark.textContent = "✓";
      li.appendChild(mark);
    } else if (!def.auto) {
      const btn = document.createElement("button"); btn.className = "task-check";
      btn.textContent = def.goal ? "打卡 +1" : "打卡";
      btn.addEventListener("click", () => { playSound("pop"); progressTask(task.id); });
      li.appendChild(btn);
    }
    list.appendChild(li);
  });
}
function feedBubble(text, ms) {
  const b = $("#feed-bubble");
  b.textContent = withTitle(text); b.hidden = false;
  clearTimeout(feedBubble._t);
  feedBubble._t = setTimeout(() => { b.hidden = true; }, ms || 2600);
}
function spawnHearts(n) {
  const box = $("#feed-hearts");
  for (let i = 0; i < n; i++) {
    const h = document.createElement("i");
    h.textContent = "♥";
    h.style.left = (38 + Math.random() * 24) + "%";
    h.style.fontSize = (13 + Math.random() * 11) + "px";
    h.style.animationDelay = (i * 0.22) + "s";
    box.appendChild(h);
    setTimeout(() => h.remove(), 2600 + i * 220);
  }
}
function feedFood(food) {
  if (feeding || !(game.foods[food.id] > 0)) return;
  feeding = true;
  game.foods[food.id] -= 1;
  game.love = Math.max(0, game.love + food.love);
  game.fed += 1;
  game.satiety = Math.min(100, currentSatiety() + food.fill);
  game.satietyAt = Date.now(); saveGame(); renderFeed();
  const room = $("#room"), wrap = $("#feed-pet-wrap"), pet = $("#feed-pet");
  const fly = document.createElement("div");
  fly.className = "feed-fly"; fly.innerHTML = food.svg;
  fly.style.left = "18px"; fly.style.bottom = "18px"; room.appendChild(fly);
  playSound("pop");
  requestAnimationFrame(() => {
    fly.style.left = "calc(50% - 17px)"; fly.style.bottom = "112px";
    fly.style.transform = "scale(.55) rotate(-8deg)"; fly.style.opacity = ".92";
  });
  feedBubble(food.id === "broccoli" ? "呜…是花椰菜…" : "啊…！是" + food.name + "…");
  setTimeout(() => {
    fly.remove();
    if (food.id === "broccoli") {
      setFeedPose(pet, "assets/pose-think.png", "think");
      feedBubble("呜呜…吉伊不喜欢花椰菜…", 3200);
      setTimeout(() => { setFeedPose(pet, "assets/pose-idle.png", "idle"); feeding = false; renderFeed(); }, 2200);
      return;
    }
    wrap.classList.add("eating");
    let open = false;
    const chewIv = setInterval(() => {
      open = !open;
      setFeedPose(pet, open ? "assets/pose-eat-a.png" : "assets/pose-eat-b.png", "eat");
      playSound("chew");
    }, 280);
    spawnHearts(4);
    setTimeout(() => {
      clearInterval(chewIv);
      setFeedPose(pet, "assets/pose-hop-a.png", "hop");
      wrap.classList.remove("eating"); wrap.classList.add("happy");
      spawnHearts(5); playSound("happy");
      feedBubble(["嗯…好好吃…", "那个…谢谢{称呼}…", "啊…！甜甜的…"][Math.floor(Math.random() * 3)], 3000);
      progressTask("feed");
      setTimeout(() => {
        wrap.classList.remove("happy"); setFeedPose(pet, "assets/pose-idle.png", "idle");
        feeding = false; renderFeed();
      }, 1300);
    }, 2240);
  }, 660);
}

/* 陪玩：每个游戏一套独立动作——追球跑跳 / 唱歌摇摆+音符 /
   躲猫猫缩进床边再探头 / 摸摸头压扁回弹+爱心；不用旧帧 */
let playTimers = [];
function clearPlay(wrap, pet) {
  playTimers.forEach(clearTimeout); playTimers = [];
  wrap.classList.remove("playing", "happy", "play-chase", "play-sing", "play-peek", "play-pat");
  const ball = $("#play-ball"); if (ball) ball.hidden = true;
  const notes = $("#play-notes"); if (notes) notes.classList.remove("on");
  if (pet) setFeedPose(pet, "assets/pose-idle.png", "idle");
}
function playLater(fn, ms) { playTimers.push(setTimeout(fn, ms)); }
document.querySelectorAll("[data-play]").forEach((b) =>
  b.addEventListener("click", () => {
    const kind = b.dataset.play, wrap = $("#feed-pet-wrap"), pet = $("#feed-pet");
    clearPlay(wrap, pet); void wrap.offsetWidth;
    playSound(kind === "music" ? "happy" : "pop");
    game.love += kind === "pat" ? 1 : 2; saveGame();
    if (kind === "ball") {
      // 追球：球滚向右，吉伊左右脚交替小跑追过去，扑住后开心弹
      const ball = $("#play-ball"); ball.hidden = false;
      ball.style.animation = "none"; void ball.offsetWidth; ball.style.animation = "";
      wrap.classList.add("play-chase");
      feedBubble("啊…！小球，等等吉伊…");
      let pf = 0; setFeedPose(pet, "assets/pose-play-a.png", "play");
      const piv = setInterval(() => { pf = 1 - pf; setFeedPose(pet, pf ? "assets/pose-play-b.png" : "assets/pose-play-a.png", "play"); }, 260);
      playTimers.push(piv);
      playLater(() => {
        clearInterval(piv); ball.hidden = true;
        wrap.classList.remove("play-chase"); void wrap.offsetWidth; wrap.classList.add("happy");
        setFeedPose(pet, "assets/pose-hop-a.png", "hop"); spawnHearts(4); playSound("happy");
        feedBubble("嗯！抓住啦…！");
      }, 2300);
      playLater(() => clearPlay(wrap, pet), 3600);
    } else if (kind === "music") {
      // 唱歌：身体左右摇摆、头顶音符飘，唱完鞠个小躬
      setFeedPose(pet, "assets/pose-sing.png", "sing");
      wrap.classList.add("play-sing");
      $("#play-notes").classList.add("on");
      feedBubble("啦…啦啦…♪", 3200);
      playLater(() => { wrap.classList.remove("play-sing"); wrap.classList.add("happy"); spawnHearts(3); }, 3000);
      playLater(() => clearPlay(wrap, pet), 4300);
    } else if (kind === "peek") {
      // 躲猫猫：缩到床边只露头顶，再探出来左右张望，最后蹦出来
      setFeedPose(pet, "assets/pose-think.png", "think");
      wrap.classList.add("play-peek");
      feedBubble("那个…吉伊藏好了吗…？");
      playLater(() => feedBubble("…{称呼}找到吉伊了吗…？"), 1400);
      playLater(() => {
        wrap.classList.remove("play-peek"); void wrap.offsetWidth; wrap.classList.add("happy");
        setFeedPose(pet, "assets/pose-hop-b.png", "hop"); spawnHearts(5); playSound("happy");
        feedBubble("啊…！被{称呼}找到啦");
      }, 2700);
      playLater(() => clearPlay(wrap, pet), 4000);
    } else {
      // 摸摸头：吉伊压扁又回弹（待机帧+爱心），不画手掌
      setFeedPose(pet, "assets/pose-idle.png", "idle");
      wrap.classList.add("play-pat");
      spawnHearts(4);
      feedBubble("嗯…{称呼}的手暖暖的…");
      playLater(() => spawnHearts(3), 900);
      playLater(() => clearPlay(wrap, pet), 2400);
    }
    progressTask("play"); renderFeed();
  }));

/* 商城 */
document.querySelectorAll("[data-shop-cat]").forEach((b) =>
  b.addEventListener("click", () => {
    shopCat = b.dataset.shopCat;
    document.querySelectorAll("[data-shop-cat]").forEach((x) => x.classList.toggle("sel", x === b));
    playSound("pop"); renderShop();
  }));
function renderShop() {
  $("#coin-count").textContent = game.coins;
  const items = shopCat === "food" ? FOODS : shopCat === "furniture" ? FURNITURE : CLOTHES;
  const grid = $("#shop-grid"); grid.innerHTML = "";
  $("#shop-note").textContent = shopCat === "food" ? "买好就放进食物里，点喂食选给吉伊。" :
    shopCat === "furniture" ? "买好的家具去小家摆上。" : "买好的衣服去衣柜换上。";
  items.forEach((item) => {
    const owned = shopCat === "furniture" ? game.furniture.includes(item.id)
      : shopCat === "clothes" ? game.clothes.includes(item.id) : false;
    const count = shopCat === "food" ? (game.foods[item.id] || 0) : 0;
    const btn = document.createElement("button");
    btn.className = "shop-item" + (owned ? " owned" : "");
    btn.innerHTML = item.svg + "<span>" + item.name + "</span><small>" +
      (shopCat === "food" ? "已有 " + count + " 份" : withTitle(item.desc)) + "</small>" +
      '<span class="shop-price"><i></i>' + item.price + "</span>" +
      (owned ? '<i class="shop-owned">已有</i>' : "");
    btn.addEventListener("click", () => buyItem(item, btn));
    grid.appendChild(btn);
  });
}
function buyItem(item, btn) {
  const owned = shopCat === "furniture" ? game.furniture.includes(item.id)
    : shopCat === "clothes" ? game.clothes.includes(item.id) : false;
  if (owned) { feedBubble("这个已经有啦…"); showGameView(shopCat === "furniture" ? "home" : "wardrobe"); return; }
  if (game.coins < item.price) {
    btn.classList.remove("shake"); void btn.offsetWidth; btn.classList.add("shake");
    $("#shop-note").textContent = "金币不够啦…做今日任务可以得金币哦。";
    playSound("soft"); return;
  }
  game.coins -= item.price;
  if (shopCat === "food") game.foods[item.id] = (game.foods[item.id] || 0) + 1;
  else if (shopCat === "furniture") { game.furniture.push(item.id); game.placed.push(item.id); }
  else game.clothes.push(item.id);
  saveGame(); playSound("coin"); spawnHearts(2);
  $("#shop-note").textContent = "买好啦：" + item.name + "。";
  renderShop(); renderFeed();
}

/* 小家 */
function renderHome() {
  renderMess();
  renderDecorInto($("#home-decor"), true);
  const row = $("#owned-furniture"); row.innerHTML = "";
  if (!game.furniture.length) {
    row.innerHTML = '<span class="panel-note">还没有家具，去商城看看吧。</span>';
    return;
  }
  game.furniture.forEach((id) => {
    const item = FURNITURE.find((f) => f.id === id);
    const btn = document.createElement("button");
    btn.className = "owned-chip" + (game.placed.includes(id) ? " placed" : "");
    btn.textContent = item.name + (game.placed.includes(id) ? " · 摆着" : " · 收着");
    btn.addEventListener("click", () => {
      if (game.placed.includes(id)) game.placed = game.placed.filter((x) => x !== id);
      else game.placed.push(id);
      saveGame(); playSound("pop"); renderHome(); renderFeed();
    });
    row.appendChild(btn);
  });
}

/* 衣柜 */
function renderWardrobe() {
  const grid = $("#wardrobe-grid"); grid.innerHTML = "";
  CLOTHES.forEach((item) => {
    const owned = game.clothes.includes(item.id);
    const wearing = game.wearing.includes(item.id);
    const btn = document.createElement("button");
    btn.className = "clothes-item" + (wearing ? " wearing" : "") + (pickedClothes === item.id ? " picked" : "");
    btn.innerHTML = item.svg + "<span>" + item.name + "</span><small>" +
      (wearing ? "穿着呢" : owned ? "点我拿起来" : item.price + " 金币 · 商城买") + "</small>";
    btn.addEventListener("click", () => {
      pickedClothes = item.id; playSound("pop");
      const previewIds = Array.from(new Set(game.wearing.concat(item.id)));
      $("#clothes-detail").innerHTML = "<b>" + item.name + "</b><span>" + withTitle(item.desc) + "</span>" +
        '<div class="tryon-stage"><img src="assets/pose-idle.png" alt="吉伊试穿" draggable="false" /><div class="tryon-outfit">' + outfitHtml(previewIds, "idle") + "</div></div>" +
        '<div class="row-btns"><button class="ghost-btn" id="tryon-btn">' + (tryOnId === item.id ? "脱下试穿" : "试穿一下") + "</button>" + (owned
          ? '<button class="primary-btn" id="wear-btn">' + (wearing ? "脱下来" : "给吉伊穿上") + "</button>"
          : '<button class="primary-btn" id="goto-shop">去商城买</button>') + "</div>";
      $("#tryon-btn").addEventListener("click", () => {
        tryOnId = tryOnId === item.id ? null : item.id;
        const ids = tryOnId ? Array.from(new Set(game.wearing.concat(tryOnId))) : game.wearing;
        $("#feed-outfit").innerHTML = outfitHtml(ids, currentFeedPose);
        feedBubble(tryOnId ? "那个…试穿看看，好看吗…？" : "嗯…脱下来啦");
        playSound("happy"); spawnHearts(2);
        $("#tryon-btn").textContent = tryOnId ? "脱下试穿" : "试穿一下";
      });
      const wear = $("#wear-btn");
      if (wear) wear.addEventListener("click", () => {
        if (game.wearing.includes(item.id)) game.wearing = game.wearing.filter((x) => x !== item.id);
        else game.wearing.push(item.id);
        game.love += 1; saveGame(); playSound("happy"); spawnHearts(3);
        feedBubble("那个…好看吗，{称呼}…？");
        renderWardrobe(); renderFeed();
      });
      const go = $("#goto-shop");
      if (go) go.addEventListener("click", () => {
        shopCat = "clothes";
        document.querySelectorAll("[data-shop-cat]").forEach((x) => x.classList.toggle("sel", x.dataset.shopCat === "clothes"));
        showGameView("shop");
      });
      renderWardrobe();
    });
    grid.appendChild(btn);
  });
}

/* 聊天 */
function chatReply(text) {
  const t = text.toLowerCase();
  if (/累|困|睡/.test(t)) return "那个…{称呼}休息一下吧，吉伊陪着…";
  if (/吃|饿|布丁|寿喜烧|酸奶/.test(t)) return "啊…！吉伊想吃布丁…寿喜烧也想吃…";
  if (/花椰菜/.test(t)) return "呜…花椰菜不要…";
  if (/唱|歌/.test(t)) return "啦…啦啦…♪ 唱给{称呼}听…";
  if (/喜欢|爱|可爱|萌/.test(t)) return "嗯…吉伊也喜欢{称呼}…！";
  if (/哭|难过|委屈/.test(t)) return "那个…没关系的，吉伊在这里…";
  if (/工作|代码|忙/.test(t)) return "嗯！{称呼}加油，吉伊帮你敲键盘…";
  if (/你好|嗨|在吗/.test(t)) return "啊…！{称呼}，吉伊在哦…";
  return ["嗯嗯…吉伊听着呢…", "那个…然后呢…？", "啊…！这样呀…", "嗯…{称呼}说的吉伊都记着…"][Math.floor(Math.random() * 4)];
}
function renderChat() {
  const log = $("#chat-log"); log.innerHTML = "";
  const msgs = game.chats.length ? game.chats : [{ from: "pet", text: "那个…{称呼}，今天想和吉伊说什么…？" }];
  msgs.slice(-30).forEach((m) => {
    const row = document.createElement("div");
    row.className = "chat-msg" + (m.from === "me" ? " me" : "");
    if (m.from !== "me") {
      const img = document.createElement("img"); img.src = "assets/chiikawa-face.png"; img.alt = "";
      row.appendChild(img);
    }
    const b = document.createElement("div"); b.className = "chat-bubble"; b.textContent = m.from === "me" ? m.text : withTitle(m.text);
    row.appendChild(b); log.appendChild(row);
  });
  log.scrollTop = log.scrollHeight;
}
function sendChat(text) {
  text = (text || "").trim();
  if (!text) return;
  game.chats.push({ from: "me", text });
  game.love += 1; saveGame(); renderChat(); playSound("pop");
  setTimeout(() => {
    game.chats.push({ from: "pet", text: chatReply(text) });
    game.chats = game.chats.slice(-40); saveGame();
    playSound("soft"); renderChat(); progressTask("chat"); renderFeed();
  }, 650);
}
$("#chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  sendChat($("#chat-input").value);
  $("#chat-input").value = "";
});
$("#chat-input").addEventListener("keydown", (e) => e.stopPropagation());
document.querySelectorAll("[data-chat-quick]").forEach((b) =>
  b.addEventListener("click", () => sendChat(b.dataset.chatQuick)));
$("#chat-pat").addEventListener("click", () => {
  game.love += 1; saveGame(); playSound("happy"); spawnHearts(3);
  game.chats.push({ from: "pet", text: "嗯…{称呼}摸摸吉伊了，暖暖的…" });
  renderChat(); progressTask("poke"); renderFeed();
});


/* ---------------- 设置 ---------------- */
function applySettings() {
  document.documentElement.style.setProperty("--pet-scale", settings.size);
  document.documentElement.style.setProperty("--pet-opacity", settings.opacity);
  $("#set-size").value = settings.size;
  $("#size-val").textContent = Math.round(settings.size * 100) + "%";
  $("#set-opacity").value = settings.opacity;
  $("#opacity-val").textContent = Math.round(settings.opacity * 100) + "%";
  $("#set-speech").value = settings.speech;
  $("#speech-val").textContent = ["少说话", "刚刚好", "话很多"][settings.speech];
  $("#set-top").setAttribute("aria-checked", String(settings.alwaysTop));
  $("#set-sound").setAttribute("aria-checked", String(settings.sound !== false));
  if (document.activeElement !== $("#set-title")) $("#set-title").value = ownerTitle();
  document.querySelectorAll("[data-owner-template]").forEach((el) => {
    el.textContent = withTitle(el.dataset.ownerTemplate);
  });
  $("#menu-status").textContent = withTitle(STATUS_TEXT[state] || "陪{称呼}中…");
}
$("#set-size").addEventListener("input", (e) => {
  settings.size = Number(e.target.value);
  saveSettings(); applySettings();
});
$("#set-opacity").addEventListener("input", (e) => {
  settings.opacity = Number(e.target.value);
  saveSettings(); applySettings();
});
$("#set-speech").addEventListener("input", (e) => {
  settings.speech = Number(e.target.value);
  saveSettings(); applySettings();
  say(["嗯…吉伊安静一点", "嗯…这样刚刚好", "啊…！吉伊多说一点"][settings.speech]);
});
$("#set-sound").addEventListener("click", () => {
  settings.sound = settings.sound === false;
  saveSettings(); applySettings();
  if (settings.sound) playSound("happy");
});
$("#set-top").addEventListener("click", () => {
  settings.alwaysTop = !settings.alwaysTop;
  saveSettings(); applySettings();
  if (invoke) invoke("set_always_on_top", { on: settings.alwaysTop }).catch(() => {});
  else say("那个…预览里改不了置顶哦");
});
$("#set-title").addEventListener("change", (e) => {
  settings.title = cleanTitle(e.target.value);
  e.target.value = settings.title;
  saveSettings(); applySettings(); renderChat();
  if (!$("#game-shop").hidden) renderShop();
  if (!$("#game-wardrobe").hidden) renderWardrobe();
  say("嗯…以后就叫" + settings.title + "啦");
});
$("#set-title").addEventListener("keydown", (e) => e.stopPropagation());
function renderLinkEditor() {
  const box = $("#link-editor");
  box.innerHTML = "";
  settings.links.forEach((link, i) => {
    const row = document.createElement("div");
    row.className = "link-row";
    const nameInput = document.createElement("input");
    nameInput.className = "lname-input";
    nameInput.value = link.name;
    nameInput.placeholder = "名称";
    nameInput.maxLength = 12;
    nameInput.addEventListener("keydown", (e) => e.stopPropagation());
    nameInput.addEventListener("change", () => {
      const name = nameInput.value.trim();
      if (name !== settings.links[i].name) {
        settings.links[i].name = name;
        settings.links[i].apps = name ? [name] : [];
      }
      saveSettings(); renderQuickLinks();
      say("嗯…改好啦");
    });
    const input = document.createElement("input");
    input.value = link.path;
    input.placeholder = "应用路径，如 /Applications/xxx.app";
    input.addEventListener("keydown", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      settings.links[i].path = input.value.trim();
      saveSettings();
      renderQuickLinks();
      say("嗯…改好啦");
    });
    row.append(nameInput, input);
    box.appendChild(row);
  });
}
$("#reset-pos").addEventListener("click", () => {
  if (invoke) invoke("reset_position").catch(() => {});
  else say("那个…预览里不用归位哦");
});
$("#quit-btn").addEventListener("click", () => {
  say("呜…{称呼}下次再叫吉伊哦", 2000);
  if (invoke) setTimeout(() => invoke("quit_app").catch(() => {}), 900);
});

/* ---------------- Tauri 集成 ---------------- */
async function initTauri() {
  if (!TAURI) return;
  try {
    // 全局按键（Rust rdev 线程 emit；需要 macOS 辅助功能权限）
    await TAURI.event.listen("global-key", () => onKeyActivity());
    // 菜单栏图标叫回吉伊时打个招呼（无鼠标穿透功能）
    await TAURI.event.listen("click-through-off", () => { say("啊…！吉伊回来啦"); });
    // 启动先缩到只包住吉伊（面板没打开时不挡下面 app 的点击）
    await syncWindowSize(false);
    // 记住位置：存窗口底部中心锚点（吉伊所在处），扩/缩窗时吉伊不跳。
    // 旧版存的是 400×720 窗口左上角，换算成锚点迁移。
    const win = TAURI.window.getCurrentWindow();
    const dpr = window.devicePixelRatio || 1;
    let anchor = store.get("anchor", null);
    if (!anchor || typeof anchor.cx !== "number") {
      const old = store.get("position", null);
      if (old && typeof old.x === "number") anchor = { cx: old.x + 200 * dpr, bottom: old.y + 720 * dpr };
    }
    if (anchor) {
      await win.setPosition(new TAURI.window.PhysicalPosition(
        Math.round(anchor.cx - winLogical.w * dpr / 2),
        Math.round(anchor.bottom - winLogical.h * dpr)
      )).catch(() => {});
    }
    let moveDebounce = null;
    await win.onMoved(({ payload }) => {
      clearTimeout(moveDebounce);
      moveDebounce = setTimeout(() => store.set("anchor", {
        cx: payload.x + winLogical.w * dpr / 2,
        bottom: payload.y + winLogical.h * dpr
      }), 300);
      if (stage.classList.contains("dragging")) {
        clearTimeout(dropFallback);
        dropFallback = setTimeout(endDrag, 450);
      }
    });
    if (invoke) {
      invoke("set_always_on_top", { on: settings.alwaysTop }).catch(() => {});
      delete settings.clickThrough; invoke("set_click_through", { on: false }).catch(() => {});
    }
  } catch (e) { /* 浏览器预览或权限未开时静默降级 */ }
}

/* 窗口内按键（预览演示 + 无辅助功能权限时的兜底） */
window.addEventListener("keydown", (e) => {
  if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
  onKeyActivity();
});
window.addEventListener("mousemove", () => { if (state === "sleep") pokeActivity(); });

/* 预览页 postMessage 控制 */
window.addEventListener("message", (e) => {
  const d = e.data || {};
  if (d.type !== "pet-demo") return;
  pokeActivity();
  if (d.action === "typing") {
    let n = 0;
    const iv = setInterval(() => { onKeyActivity(); if (++n > 16) clearInterval(iv); }, 340);
  } else if (d.action === "menu") {
    togglePanel("menu");
  } else if (["idle", "sleep", "hop", "sing", "think"].includes(d.action)) {
    manualUntil = Date.now() + 12000;
    setState(d.action, { duration: d.action === "idle" ? 0 : d.action === "sleep" ? 25000 : 10000 });
  }
});

/* 输入框聚焦时通知原生降窗口 level，输入法候选框不再被面板盖住 */
const isTextField = (el) => !!el && (el.tagName === "TEXTAREA" ||
  (el.tagName === "INPUT" && ["text", "number", ""].includes(el.type || "")));
document.addEventListener("focusin", (e) => {
  if (isTextField(e.target) && invoke) invoke("set_input_active", { active: true }).catch(() => {});
});
document.addEventListener("focusout", () => {
  setTimeout(() => {
    if (!isTextField(document.activeElement) && invoke)
      invoke("set_input_active", { active: false }).catch(() => {});
  }, 60);
});

/* ---------------- 启动 ---------------- */
applySettings();
renderMemos();
renderClock();
renderFeed();
renderWater();
armWater();
renderQuickLinks();
renderLinkEditor();
prewarmPanels();
if (!TAURI) {
  const pd = store.get("preview-drag", null);
  if (pd) {
    stage.style.setProperty("--drag-x", pd.x + "px");
    stage.style.setProperty("--drag-y", pd.y + "px");
  }
}
initTauri();
setTimeout(() => sayKind("greet", 4200), 700);
