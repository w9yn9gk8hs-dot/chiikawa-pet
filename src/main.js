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

const DEFAULT_LINKS = [
  { name: "酒馆", path: "http://127.0.0.1:8000" },
  { name: "VEIL", path: "http://127.0.0.1:8787" },
  { name: "记账", path: "http://127.0.0.1:8001/记账网页版.html" }
];
const settings = Object.assign(
  { size: 1, opacity: 1, speech: 1, alwaysTop: true, water: false, links: DEFAULT_LINKS },
  store.get("settings", {})
);
/* 快捷打开迁移：旧版文件夹路径一律换成本地服务网址（设置里可改成网址或 .app 路径） */
settings.links = DEFAULT_LINKS.map((d) => {
  const old = (settings.links || []).find((l) => l.name === d.name);
  const keep = old && old.path && (/^https?:\/\//.test(old.path) || /\.app\/?$/.test(old.path));
  return { name: d.name, path: keep ? old.path : d.path };
});
function saveSettings() { store.set("settings", settings); }

/* ---------------- 台词库（吉伊语气：软软短短，跟着状态走） ---------------- */
const LINES = {
  idle: [
    "那个…妈咪在忙吗…",
    "嗯…吉伊在这里哦",
    "妈咪…要不要休息一下…",
    "呜…好安静呀",
    "那个那个…吉伊陪着妈咪",
    "啊…！妈咪看吉伊了",
    "嗯嗯…今天也要加油…",
    "妈咪…喝水了吗…",
    "吉伊…乖乖的哦",
    "那个…想吃点甜甜的…"
  ],
  typing: [
    "嗯…嗯！妈咪好厉害",
    "哒哒哒…吉伊也敲",
    "那个…代码在长大…",
    "嗯！跟上妈咪了",
    "呜…好快好快",
    "妈咪…吉伊帮你敲一半…"
  ],
  think: [
    "那个…那个…",
    "嗯…嗯…想一想…",
    "呜…有点难…",
    "那个…马上就想到了…"
  ],
  sad: [
    "呜…出错了…",
    "那个…没关系的…",
    "妈咪…再试一次…？",
    "呜呜…吉伊陪妈咪改",
    "嗯…一定能修好的…"
  ],
  sleep: [
    "呼…呼…",
    "嗯…梦到妈咪了…",
    "那个…再睡一小会儿…",
    "呼…甜甜的梦…"
  ],
  sing: [
    "啦…啦啦…♪",
    "嗯哼哼…♪",
    "那个…唱给妈咪听…♪",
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
    "嗯…妈咪戳吉伊了",
    "那个…再戳一下…？",
    "呜…脸软软的哦"
  ],
  water: [
    "妈咪…喝口水吧…",
    "那个…吉伊也渴了…",
    "嗯…休息一下眼睛…"
  ],
  pomoDone: [
    "啊…！时间到啦",
    "妈咪…休息一下吧…",
    "嗯！专注完了…好棒"
  ],
  greet: [
    "啊…！妈咪来了",
    "那个…吉伊等妈咪好久了",
    "嗯…今天也陪着妈咪"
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
  return line;
}

/* ---------------- 气泡 ---------------- */
let bubbleTimer = null;
/* 气泡自适应：按每个动作姿势图的实际头顶位置跟随，躺下/蹦起都保持正常间隔 */
const POSE_TOP = { idle:.03, typing:.03, sleep:.225, hop:.065, sing:.03, think:.03, sad:.03 };
function placeBubble() {
  const r = $("#pet-img").getBoundingClientRect();
  if (!r.height) return;
  const topFrac = POSE_TOP[state] != null ? POSE_TOP[state] : .03;
  const headTop = r.top + r.height * topFrac;
  bubble.style.bottom = Math.round(window.innerHeight - headTop + 12) + "px";
  const cx = r.left + r.width / 2;
  bubble.style.left = Math.round(Math.max(86, Math.min(window.innerWidth - 86, cx))) + "px";
}
(function bubbleLoop() { if (bubble.classList.contains("show")) placeBubble(); requestAnimationFrame(bubbleLoop); })();
function say(text, ms) {
  if (!document.querySelector(".panel:not([hidden])")) {
    bubbleText.textContent = text;
    placeBubble();
    bubble.classList.add("show");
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
  idle: "陪妈咪中…", typing: "跟妈咪一起敲…", sleep: "在小窝里睡着了…",
  hop: "蹦蹦跳跳中…", sing: "小声唱歌中…", think: "思考中…",
sad: "有点委屈…"
};

/* 动作帧姿势图：按状态切换（统一画布、底部对齐） */
const POSES = {
  idle: "assets/pose-idle.png", typing: "assets/pose-typing-a.png",
  sleep: "assets/pose-sleep.png", hop: "assets/pose-hop.png",
  sing: "assets/pose-sing.png", think: "assets/pose-think.png",
  sad: "assets/pose-sad.png"
};
const TYPING_FRAMES = ["assets/pose-typing-a.png", "assets/pose-typing-b.png"];
[...Object.values(POSES), ...TYPING_FRAMES].forEach((src) => { const i = new Image(); i.src = src; });
const petImg = $("#pet-img");
let typingFrameTimer = null;
let typingFrameIdx = 0;
function showPose(name) {
  const src = POSES[name] || POSES.idle;
  if (!petImg.src.endsWith(src)) petImg.src = src;
}
function startTypingFrames() {
  stopTypingFrames();
  typingFrameIdx = 0;
  petImg.src = TYPING_FRAMES[0];
  app.dataset.typingFrame = "a";
  const tick = () => {
    typingFrameIdx = 1 - typingFrameIdx;
    petImg.src = TYPING_FRAMES[typingFrameIdx];
    app.dataset.typingFrame = typingFrameIdx ? "b" : "a";
    // 真人节奏：快慢不一，偶尔停顿一下想一想，不机械等间隔
    const r = Math.random();
    const delay = r < 0.12 ? 340 + Math.random() * 180 : 125 + Math.random() * 105;
    typingFrameTimer = setTimeout(tick, delay);
  };
  typingFrameTimer = setTimeout(tick, 170);
}
function stopTypingFrames() {
  if (typingFrameTimer) clearTimeout(typingFrameTimer);
  typingFrameTimer = null;
}

function setState(next, opts) {
  opts = opts || {};
  state = next;
  app.dataset.state = next;
  if (next === "sleep") sleepEnteredAt = Date.now();
  if (next === "typing") startTypingFrames();
  else { stopTypingFrames(); showPose(next); }
  $("#menu-status").textContent = STATUS_TEXT[next] || "陪妈咪中…";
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
  clearTimeout(stateTimer);
  const checkStop = () => {
    if (state !== "typing") return;
    if (Date.now() - lastKeyAt >= 2400 && Date.now() > manualUntil) {
      setState("idle", { say: false });
    } else {
      stateTimer = setTimeout(checkStop, 1200);
    }
  };
  stateTimer = setTimeout(checkStop, 2500);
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
    const act = ["hop", "hop", "sing", "sing", "think", "sleep", "sad"][Math.floor(Math.random() * 7)];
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
  if (!stage.classList.contains("dragging")) return;
  stage.classList.remove("dragging");
  stage.classList.remove("dropped");
  void stage.offsetWidth;
  stage.classList.add("dropped");
  say("啊…！放下啦…", 1800);
  setTimeout(() => stage.classList.remove("dropped"), 600);
}
stage.addEventListener("mousedown", (e) => {
  downAt = { x: e.screenX, y: e.screenY, cx: e.clientX, cy: e.clientY, t: Date.now(), dragged: false };
});
window.addEventListener("mousemove", (e) => {
  if (!downAt) return;
  if (!downAt.dragged && Math.hypot(e.screenX - downAt.x, e.screenY - downAt.y) > 5) {
    downAt.dragged = true;
    pokeActivity();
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
    say("嗯…妈咪叫吉伊了…？");
  } else {
    sayKind("poke");
  }
  togglePanel("menu");
});

/* ---------------- 面板管理 ---------------- */
const panels = ["menu", "memo", "pomo", "settings"];
function showPanel(name) {
  panels.forEach((p) => { $("#" + p).hidden = p !== name; });
  if (name) bubble.classList.remove("show");
}
function togglePanel(name) {
  const el = $("#" + name);
  showPanel(el.hidden ? name : null);
}
document.querySelectorAll("[data-close]").forEach((b) =>
  b.addEventListener("click", () => showPanel(null)));
document.querySelectorAll("[data-back]").forEach((b) =>
  b.addEventListener("click", () => showPanel("menu")));
document.querySelectorAll("[data-open]").forEach((b) =>
  b.addEventListener("click", () => { pokeActivity(); showPanel(b.dataset.open); }));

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
    }
    showPanel(null);
  }));

/* 快捷打开 */
function renderQuickLinks() {
  const box = $("#quick-links");
  box.innerHTML = "";
  settings.links.forEach((link) => {
    const btn = document.createElement("button");
    btn.className = "chip";
    btn.textContent = link.name;
    btn.addEventListener("click", () => openApp(link));
    box.appendChild(btn);
  });
}
function openApp(link) {
  if (!link.path) { say("那个…路径还没填呢…"); return; }
  if (/^https?:\/\//.test(link.path)) {
    if (invoke) {
      invoke("open_url", { url: link.path })
        .then(() => say("嗯…打开" + link.name + "啦"))
        .catch(() => say("呜…打不开，去设置里看看网址…"));
    } else {
      window.open(link.path, "_blank");
      say("嗯…打开" + link.name + "啦");
    }
  } else if (invoke) {
    invoke("open_app", { path: link.path })
      .then(() => say("嗯…打开" + link.name + "啦"))
      .catch(() => say("呜…打不开，去设置里看看路径…"));
  } else {
    say("那个…预览里打不开应用哦");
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
  $("#memo-count").textContent = memos.length ? memos.length + " 篇" : "空空的";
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
  say("嗯…记在日记里啦");
}
$("#memo-add-btn").addEventListener("click", addMemo);
$("#memo-input").addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) addMemo();
});

/* ---------------- 番茄钟 ---------------- */
const pomo = { total: 25 * 60, left: 25 * 60, running: false, phase: "focus", timer: null };
function fmt(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}
function renderPomo() {
  $("#pomo-time").textContent = fmt(pomo.left);
  $("#pomo-phase").textContent = pomo.running
    ? (pomo.phase === "focus" ? "专注中…吉伊陪着" : "休息中…伸个懒腰")
    : "准备好了吗…";
  const frac = pomo.total ? pomo.left / pomo.total : 1;
  $("#pomo-arc").style.strokeDashoffset = String(326.7 * (1 - frac));
  $("#pomo-arc").style.stroke = pomo.phase === "focus" ? "#c99bb0" : "#a8c8a2";
  $("#pomo-start").textContent = pomo.running ? "暂停" : (pomo.left < pomo.total ? "继续" : "开始专注");
  const badge = $("#pomo-badge");
  badge.hidden = !pomo.running;
  badge.textContent = fmt(pomo.left);
  $("#pomo-mini").textContent = pomo.running ? fmt(pomo.left) + " 进行中" : "25 分钟";
}
function pomoTick() {
  pomo.left -= 1;
  if (pomo.left <= 0) {
    clearInterval(pomo.timer);
    pomo.running = false;
    if (pomo.phase === "focus") {
      pomo.phase = "rest";
      pomo.total = pomo.left = 5 * 60;
      setState("hop", { duration: 5000, say: false });
      sayKind("pomoDone", 5000);
    } else {
      pomo.phase = "focus";
      pomo.total = pomo.left = 25 * 60;
      say("嗯…休息好啦…继续吗…？", 5000);
    }
  }
  renderPomo();
}
$("#pomo-start").addEventListener("click", () => {
  pokeActivity();
  if (pomo.running) {
    clearInterval(pomo.timer);
    pomo.running = false;
  } else {
    pomo.running = true;
    pomo.timer = setInterval(pomoTick, 1000);
    if (pomo.phase === "focus") {
      manualUntil = Date.now() + 8000;
      setState("think", { duration: 8000 });
    }
  }
  renderPomo();
});
$("#pomo-reset").addEventListener("click", () => {
  clearInterval(pomo.timer);
  pomo.running = false;
  pomo.phase = "focus";
  pomo.left = pomo.total;
  renderPomo();
});
document.querySelectorAll("[data-pomo-min]").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("[data-pomo-min]").forEach((x) => x.classList.remove("sel"));
    b.classList.add("sel");
    clearInterval(pomo.timer);
    pomo.running = false;
    pomo.phase = "focus";
    pomo.total = pomo.left = Number(b.dataset.pomoMin) * 60;
    renderPomo();
  }));

/* ---------------- 喝水休息提醒 ---------------- */
let waterTimer = null;
function renderWater() {
  $("#water-toggle").classList.toggle("on", settings.water);
  $("#water-state").textContent = settings.water ? "开着 · 45 分钟一次" : "关着";
}
function armWater() {
  clearInterval(waterTimer);
  if (!settings.water) return;
  waterTimer = setInterval(() => {
    if (state !== "sleep") {
      sayKind("water", 6000);
        }
  }, 45 * 60 * 1000);
}
$("#water-toggle").addEventListener("click", () => {
  settings.water = !settings.water;
  saveSettings();
  renderWater();
  armWater();
  say(settings.water ? "嗯…吉伊会提醒妈咪喝水的" : "那个…不提醒了哦");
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
$("#set-top").addEventListener("click", () => {
  settings.alwaysTop = !settings.alwaysTop;
  saveSettings(); applySettings();
  if (invoke) invoke("set_always_on_top", { on: settings.alwaysTop }).catch(() => {});
  else say("那个…预览里改不了置顶哦");
});
function renderLinkEditor() {
  const box = $("#link-editor");
  box.innerHTML = "";
  settings.links.forEach((link, i) => {
    const row = document.createElement("div");
    row.className = "link-row";
    const name = document.createElement("span");
    name.className = "lname";
    name.textContent = link.name;
    const input = document.createElement("input");
    input.value = link.path;
    input.placeholder = "http://127.0.0.1:端口 或 .app 路径";
    input.addEventListener("keydown", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      settings.links[i].path = input.value.trim();
      saveSettings();
      renderQuickLinks();
      say("嗯…改好啦");
    });
    row.append(name, input);
    box.appendChild(row);
  });
}
$("#reset-pos").addEventListener("click", () => {
  if (invoke) invoke("reset_position").catch(() => {});
  else say("那个…预览里不用归位哦");
});
$("#quit-btn").addEventListener("click", () => {
  say("呜…妈咪下次再叫吉伊哦", 2000);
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
    // 记住位置
    const win = TAURI.window.getCurrentWindow();
    const saved = store.get("position", null);
    if (saved && typeof saved.x === "number") {
      await win.setPosition(new TAURI.window.PhysicalPosition(saved.x, saved.y)).catch(() => {});
    }
    let moveDebounce = null;
    await win.onMoved(({ payload }) => {
      clearTimeout(moveDebounce);
      moveDebounce = setTimeout(() => store.set("position", { x: payload.x, y: payload.y }), 300);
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
  } else if (d.action === "sad") {
    manualUntil = Date.now() + 6000;
    setState("sad", { duration: 5000 });
  } else if (d.action === "menu") {
    togglePanel("menu");
  } else if (["idle", "sleep", "hop", "sing", "think"].includes(d.action)) {
    manualUntil = Date.now() + 12000;
    setState(d.action, { duration: d.action === "idle" ? 0 : d.action === "sleep" ? 25000 : 10000 });
  }
});

/* ---------------- 启动 ---------------- */
applySettings();
renderMemos();
renderPomo();
renderWater();
armWater();
renderQuickLinks();
renderLinkEditor();
if (!TAURI) {
  const pd = store.get("preview-drag", null);
  if (pd) {
    stage.style.setProperty("--drag-x", pd.x + "px");
    stage.style.setProperty("--drag-y", pd.y + "px");
  }
}
initTauri();
setTimeout(() => sayKind("greet", 4200), 700);
