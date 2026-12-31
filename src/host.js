
var state = null;
var lrc = [], singing = false, rafId = 0, liveSources = [];

function parseLrc(txt) {
  var out = [];
  var lines = (txt || "").split("\n");
  for (var i = 0; i < lines.length; i++) {
    var re = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
    var text = lines[i].replace(/\[[^\]]*\]/g, "").trim();
    var hit;
    while ((hit = re.exec(lines[i]))) out.push({ t: +hit[1] * 60 + +hit[2], text: text });
  }
  return out.filter(function (x) { return x.text; })
    .sort(function (a, b) { return a.t - b.t; });
}
function drawLyrics(t) {
  if (!lrc.length) return;
  var i = -1;
  for (var k = 0; k < lrc.length; k++)
    if (t >= lrc[k].t && (k + 1 >= lrc.length || t < lrc[k + 1].t)) { i = k; break; }
  if (i < 0) return;
  var el = document.getElementById("lyrics");
  el.innerHTML = (state.now && state.now.singer ? "<div class=\"lrc-singer\">🎤 " + state.now.singer.replace(/</g, "&lt;") + "</div>" : "") +
    lrc.slice(Math.max(0, i - 1), i + 2).map((x, k) => {
    var cls = (k === Math.min(1, i) && x === lrc[i]) ? "line-now" : (k === 0 ? "past" : "");
    return `<div class="${cls}">${x.text.replace(/</g, "&lt;")}</div>`;
  }).join("");
}
function lrcTicker(getTime) {
  cancelAnimationFrame(rafId);
  (function loop() { drawLyrics(getTime()); rafId = requestAnimationFrame(loop); })();
}

function stopAll() {
  singing = false; cancelAnimationFrame(rafId);
  liveSources.forEach(function (src) { try { src.stop(); } catch (e) {} });
  liveSources = [];
  playAt = actx.currentTime;
  var a = document.getElementById("audio"), v = document.getElementById("vid");
  a.pause(); v.pause();                              
  if (a.getAttribute("src")) { a.removeAttribute("src"); a.load(); }   
  if (window.__pre) { try { window.__pre.pause(); window.__pre.removeAttribute("src"); window.__pre.load(); } catch (e) {} window.__pre = null; }
  v.removeAttribute("src"); v.load(); v.style.display = "none";
  document.getElementById("votebanner").style.display = "none";
  document.getElementById("votewrap").style.display = "none";
  document.getElementById("lyrics").innerHTML = "🎤";
}

var soundUnlocked = false;
function unlockSound() {               
  try { actx.resume(); } catch {}
  soundUnlocked = true;
  if (window.__pendingAudio) { var a = document.getElementById("audio"); a.src = window.__pendingAudio; a.play().catch(() => {}); window.__pendingAudio = null; }
  if (window.__pendingVid) { var pv = document.getElementById("vid"); if (pv && pv.src) { pv.play().catch(() => {}); } window.__pendingVid = null; }
}
function playNow(now) {
  stopAll();
  var who = document.getElementById("nowby");
  if (who) who.textContent = (now.singer ? "🎤 " + now.singer + " · " : "") + (now.addedBy ? "🎵 " + now.title + " — pedido por " + now.addedBy : "🎵 " + now.title);
  if (window.__cdIv) { clearInterval(window.__cdIv); window.__cdIv = null; }
  document.getElementById("vid").style.visibility = "";
  lrc = parseLrc(now.lyrics);
    if (now.mode === "media" && now.media_url) {
      var v = document.getElementById("vid");
      v.volume = 1;
    var hlsId = now.media_url.split("/").pop().replace(".mp4", "");
    var hlsBase = now.media_url.slice(0, now.media_url.lastIndexOf("/")).replace("/media", "/hls");
    var hlsFile = hlsBase + "/" + hlsId + "/index.m3u8";
    v.style.display = ""; v.src = hlsFile;
    v.onerror = function () {
      if (v.src.indexOf("/hls/") !== -1) v.src = now.media_url;
    };
    v.onloadedmetadata = function () {
      var t = window.__pendingSeek != null ? window.__pendingSeek : (now.progress || 0);
      window.__pendingSeek = null;
      if (t && isFinite(t) && v.duration && t < v.duration) { try { v.currentTime = t; } catch (e) {} }
    };
    var tryPlayV = function (n) {
      var p = v.play();
      if (p && p.catch) p.catch(function () {
        if (n > 0) setTimeout(function () { tryPlayV(n - 1); }, 800);
        else { window.__pendingVid = now.media_url; unlockSound(); }
      });
    };
    tryPlayV(4);
    singing = true;
    lrcTicker(() => v.currentTime || 0);
    v.onended = () => send("songEnd");
    if (!now.lyrics) send("needLrc", { songId: now.songId, title: now.title, artist: now.artist });
    if (!window.__progTimer) window.__progTimer = setInterval(() => {
      var v = document.getElementById("vid");
      if (v.src && !v.paused && !v.seeking) send("progress", { songId: state.now && state.now.songId, t: v.currentTime });
    }, 2000);
    preloadNext();
  } else if (now.audio_url) {
    var a = document.getElementById("audio");
    a.volume = 1;
    a.src = now.audio_url;
    a.onloadedmetadata = function () {
      var t = window.__pendingSeek != null ? window.__pendingSeek : (now.progress || 0);
      window.__pendingSeek = null;
      if (t && isFinite(t) && a.duration && t < a.duration) { try { a.currentTime = t; } catch (e) {} }
    };
    var tryPlayA = function (n) {
      var p = a.play();
      if (p && p.catch) p.catch(function () {
        if (n > 0) setTimeout(function () { tryPlayA(n - 1); }, 800);
        else if (!soundUnlocked) { window.__pendingAudio = now.audio_url; unlockSound(); }
      });
    };
    tryPlayA(4);
    singing = true;
    lrcTicker(() => a.currentTime || 0);
      a.onended = () => send("songEnd");
  }
}

setInterval(function () {                        
  if (!singing || !state || state.phase !== "singing") return;
  var v = document.getElementById("vid"), a = document.getElementById("audio");
  if (v && v.src && v.paused && v.readyState >= 2) { var p1 = v.play(); if (p1 && p1.catch) p1.catch(function () {}); }
  if (a && a.src && a.paused && a.readyState >= 2) { var p2 = a.play(); if (p2 && p2.catch) p2.catch(function () {}); }
}, 3000);
var actx = new (window.AudioContext || window.webkitAudioContext)();
var playAt = actx.currentTime;
function onAudio(chunk) {
  if (singing) return;
  var i16 = new Int16Array(chunk);
  var f32 = new Float32Array(i16.length);
  for (var i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
  var buf = actx.createBuffer(1, f32.length, 16000);
  buf.getChannelData(0).set(f32);
  var src = actx.createBufferSource(); src.buffer = buf; src.connect(actx.destination);
  liveSources.push(src);
  src.onended = function () {
    var i = liveSources.indexOf(src);
    if (i !== -1) liveSources.splice(i, 1);
  };
  if (playAt < actx.currentTime) playAt = actx.currentTime + 0.05;
  src.start(playAt); playAt += buf.duration;
}
function onMsg(m) {
  if (m.type === "room") { state = m.state; render(); }
  else if (m.type === "now") { playNow(m.now); state && (state.phase = "singing"); }
  else if (m.type === "playNow") {                              
    var pv = document.getElementById("vid");
    try {
      var pf = pv.play();
      if (pf && pf.then) pf.then(function () {
        try { if (pv.webkitEnterFullscreen) pv.webkitEnterFullscreen();          
              else if (pv.requestFullscreen) pv.requestFullscreen();             
        } catch (e) {}
      }).catch(function () {});
    } catch (e) {}
  }
  else if (m.type === "votes") { document.getElementById("vsum").textContent = m.sum; document.getElementById("vcnt").textContent = `(${m.count} votos)`; }
  else if (m.type === "result") {
    chatAdd(`<b>${m.title}</b> recebeu nota ${m.sum} (${m.count} votos)${m.team ? ` — ${m.team} agora com ${m.teamTotal}` : ""}`);
    stopAll();
    if (m.team) document.getElementById(m.team === state.teams.a ? "scorea" : "scoreb").textContent = m.teamTotal;
  }
  else if (m.type === "float") bubble(`<div class="emoji">${m.emoji}</div>`);
  else if (m.type === "floatMsg") bubble(`<div class="msg" data-who="${m.name.replace(/</g, "&lt;")}">${m.text.replace(/</g, "&lt;")}</div>`);
  else if (m.type === "chat" || m.type === "sys") chatAdd(m.type === "sys" ? `<span class="sys">${m.text}</span>` : `<b>${m.name}:</b> ${m.text.replace(/</g, "&lt;")}`);
  else if (m.type === "countdown") {          
    var ly = document.getElementById("lyrics");
    var n = m.secs;
    ly.style.display = "";
    document.getElementById("vid").style.visibility = "hidden";
    var who = m.singer ? "🎤 vez de " + m.singer.replace(/</g, "&lt;") : "prepare-se!";
    var iv = setInterval(function () {
      ly.textContent = who + " — " + n;
      if (n-- <= 0) { clearInterval(iv); }
    }, 1000);
    ly.textContent = who + " — " + n;
    window.__cdIv = iv;
  }
  else if (m.type === "fx") {
    var fx = new Audio(m.src); fx.volume = 1; fx.play().catch(() => {});
    chatAdd("<span class=\"sys\">" + (m.by || "alguém") + " apertou o efeito: " + String(m.name || "").replace(/</g, "&lt;") + "</span>");
  }
  else if (m.type === "songQueued") {
    var t = document.createElement("div");
    t.className = "queued-toast";
    t.textContent = "🎵 " + m.title + " · escolhida por " + m.by;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 5000);
  }
  else if (m.type === "dlProgress") {
    var box = document.getElementById("dlbar");
    if (!box) {
      box = document.createElement("div");
      box.id = "dlbar";
      box.style.cssText = "position:fixed;left:50%;top:14%;transform:translateX(-50%);z-index:40;background:rgba(15,32,39,.85);color:#fff;border-radius:999px;padding:.6em 1.3em;font-weight:700;font-size:1.2rem;text-shadow:0 1px 4px rgba(0,0,0,.8)";
      document.body.appendChild(box);
    }
    if (m.pct < 0 || m.pct >= 100) { box.remove(); }
    else box.textContent = "⬇ baixando música pro telão… " + m.pct + "%";
  }
  else if (m.type === "reload") location.reload();
  else if (m.type === "tglLrc") document.getElementById("tgl-lrc").click();
  else if (m.type === "phase" && m.phase === "voting") {
    voteStart = Date.now();
    document.getElementById("votebanner").style.display = "";
  }
  else if (m.type === "seek" && state && state.now && m.songId === state.now.songId) {   
    var v = document.getElementById("vid");
    if (v.readyState < 1) { window.__pendingSeek = m.t; }
    else { try { if (v.duration && m.t < v.duration) v.currentTime = m.t; } catch (e) {} }
  }
  else if (m.type === "lyrics" && state && state.now && m.songId === state.now.songId) {   
    lrc = parseLrc(m.lyrics);
    if (!singing && state.now.mode !== "yt") { var a = document.getElementById("audio"); singing = true; lrcTicker(() => a.currentTime || 0); }
  }
}
function bubble(inner) {             
  var b = document.createElement("div");
  b.className = "bubble";
  b.innerHTML = inner;
  b.style.left = `${10 + Math.random() * 80}vw`;
  b.style.animationDuration = `${4 + Math.random() * 3}s`;
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 7000);
}
function chatAdd(html) {
  var c = document.getElementById("chat");
  c.insertAdjacentHTML("beforeend", `<div>${html}</div>`); c.scrollTop = 1e9;
}
function send(type, extra) { if (ws.readyState === 1) ws.send(JSON.stringify({ type, ...extra })); }

var ws, backoff = 500, hb;
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    backoff = 500; send("hello", { role: "host" });
    setStatus("st-on", "● online");
    speak("Kantada da Galera online!");
    clearInterval(hb);
    hb = setInterval(() => {
      var t0 = Date.now();
      send("ping", { t: t0 });                     
    }, 5000);
  };
  ws.onmessage = ev => {
    if (ev.data instanceof ArrayBuffer) return;     
    var m = JSON.parse(ev.data);
    if (m.type === "pong") {
      var ms = Date.now() - m.t;
      var on = state ? state.usersOnline || 0 : 0;
      setStatus("st-on", "● online · " + ms + "ms · " + on + (on === 1 ? " pessoa" : " pessoas"));
    } else onMsg(m);
  };
  ws.onclose = ev => {
    if (ev.code === 4001) return;              
    setStatus("st-off", "● offline — reconectando…");
    clearInterval(hb);
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 8000);
    chatAdd('<span class="sys">reconectando…</span>');
  };
}

connect();

function setVideoTab(on) {
  document.body.classList[on ? "add" : "remove"]("video-tab");
}
function idleLoop(on2) {
  var v = document.getElementById("vid");
  if (on2) {
    if (v.src.indexOf("cB_CwY9dhrA") === -1) {
      v.style.display = ""; v.style.visibility = "";
      v.muted = true; v.loop = true; v.volume = 1;
      v.src = "/hls/cB_CwY9dhrA/index.m3u8";
      v.onerror = function () { if (v.src.indexOf("/hls/") !== -1) v.src = "/media/cB_CwY9dhrA.mp4"; };
      v.play().catch(function () { setTimeout(function () { v.play().catch(function () {}); }, 1200); });
    }
  } else {
    if (v.src.indexOf("cB_CwY9dhrA") !== -1) {
      v.removeAttribute("src"); v.load();
      v.muted = false; v.loop = false;
    }
  }
}
function render() {
  document.getElementById("online").textContent = `${state.usersOnline} online`;
  var idle = !state.now && state.phase === "idle";
  idleLoop(idle && state.features && state.features.beachVideoAutoplay);
  var box = document.getElementById("idlebox");
  box.style.display = idle ? "" : "none";
  box.style.visibility = idle ? "" : "hidden";
  var crabs = document.querySelectorAll(".crab");
  for (var i = 0; i < crabs.length; i++) crabs[i].style.display = idle ? "" : "none";
  document.body.classList.toggle("video-mode", !idle && state.now && state.now.mode === "media");
  document.getElementById("player").style.display = "none";
  document.getElementById("singerline").textContent = state.rotation.length ? `Próximos: ${state.rotation.slice(0, 3).join(" → ")}` : "Fila de cantores vazia";
  document.getElementById("modeline").textContent =
    { solo: "🎮 SOLO", competitivo: "⚔️ COMPETITIVO", times: "🤝 TIMES" }[state.gameMode] || state.gameMode;
  if (state.gameMode === "solo") {
    document.getElementById("teama").textContent = "🥇 " + (state.top[0] ? `${state.top[0][0]}` : "—");
    document.getElementById("scorea").textContent = state.top[0] ? state.top[0][1] : 0;
    document.getElementById("teamb").textContent = "🥈 " + (state.top[1] ? state.top[1][0] : "—");
    document.getElementById("scoreb").textContent = state.top[1] ? state.top[1][1] : 0;
  } else if (state.gameMode === "times") {
    document.getElementById("teama").textContent = "Pontos da galera 🤝";
    document.getElementById("scorea").textContent = state.partyScore;
    document.getElementById("teamb").textContent = "";
    document.getElementById("scoreb").textContent = "";
  } else {
    document.getElementById("teama").textContent = state.teams.a;
    document.getElementById("scorea").textContent = state.teams.scores[state.teams.a];
    document.getElementById("teamb").textContent = state.teams.b;
    document.getElementById("scoreb").textContent = state.teams.scores[state.teams.b];
  }
  var sc = state.teams.scores, ta = state.teams.a, tb = state.teams.b;
  document.querySelector(".scoreboard .team:nth-child(2)").classList.toggle("winning", sc[ta] > sc[tb]);
  document.querySelector(".scoreboard .team:nth-child(3)").classList.toggle("winning", sc[tb] > sc[ta]);
  document.getElementById("queue").innerHTML = state.queue.map(s =>
    `<li class="row"><button class="qplay" data-id="${s.id}" title="tocar agora">▶</button><span class="pill">${s.mode === "yt" ? "YT" : "audio"}</span> ${s.title} — ${s.artist} <i class="muted">por ${s.added_by}</i></li>`).join("") || `<li class="muted">fila vazia</li>`;
  var qbtns = document.querySelectorAll(".qplay");
  for (var qb = 0; qb < qbtns.length; qb++) qbtns[qb].onclick = function () {
    send("playItem", { songId: parseInt(this.getAttribute("data-id"), 10) });
    setVideoTab(true);                              
  };
  var vw = document.getElementById("votewrap");
  if (state.phase === "voting") vw.style.display = "";
}

function goFullscreen() {
  try { document.documentElement.requestFullscreen().catch(() => {}); } catch {}
}
goFullscreen();
if (!document.fullscreenElement) setTimeout(() => {
  if (document.fullscreenElement) return;
  var p = document.createElement("div");
  p.className = "fsHint"; p.textContent = "🖥️ tela cheia";
  p.title = "O navegador bloqueou o fullscreen automático — clique para ativar";
  p.onclick = () => { goFullscreen(); p.remove(); };
  document.body.appendChild(p);
}, 5000);
document.addEventListener("fullscreenchange", () => {
  if (document.fullscreenElement) { var h = document.querySelector(".fsHint"); if (h) h.remove(); }
});
(function startGate() {
  var b = document.createElement("button");
  b.textContent = "▶ começa — tela cheia";
  b.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:200;background:rgba(12,26,33,.88);border:none;color:#fdf6e9;font-size:clamp(22px,4.5vw,44px);font-weight:700;cursor:pointer;font-family:inherit";
  b.onclick = function () {
    b.remove();
    goFullscreen();
    unlockSound();
    speak("Kantada da Galera!");
  };
  document.body.appendChild(b);
})();
function speak(text) {                    
  try {
    var u = new SpeechSynthesisUtterance(text);
    u.lang = "pt-BR";
    u.rate = 1;
    speechSynthesis.speak(u);
  } catch (e) {}
}
var statusEl = null;
function setStatus(cls, label) {
  if (!statusEl) {
    statusEl = document.createElement("div");
    statusEl.style.cssText = "position:fixed;left:1rem;bottom:3.4rem;z-index:46;border-radius:999px;padding:.45em .95em;font-size:clamp(12px,1.7vh,18px);font-weight:700;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.8);background:rgba(15,32,39,.7);box-shadow:0 4px 16px rgba(0,0,0,.3)";
    document.body.appendChild(statusEl);
  }
  statusEl.className = cls;
  statusEl.textContent = label;
}
function fsOnce(ev) {                                       
  if (!document.fullscreenElement) goFullscreen();
  if (!soundUnlocked) unlockSound();
  ["click", "keydown", "touchstart"].forEach(function (e) { document.removeEventListener(e, fsOnce, true); });
}
["click", "keydown", "touchstart"].forEach(function (ev) { document.addEventListener(ev, fsOnce, true); });
document.getElementById("refreshbtn").onclick = () => location.reload();
var lastSeq = 0, pollTimer = null;
(function startPoll() {                  
  if (!pollTimer) pollTimer = setInterval(poll, 2000);
})();
function blinkEye() {
  var hud = document.getElementById("hudbtn");
  if (!hud) return;
  var n = 0;
  var iv = setInterval(function () {
    hud.style.opacity = n % 2 ? "" : ".15";
    if (++n >= 6) { clearInterval(iv); hud.style.opacity = ""; }
  }, 250);
}
function preloadNext() {                 
  try {
    var q = state && state.queue || [];
    var nxt = q[0];
    if (!nxt || !nxt.yt_id) { if (window.__pre) { window.__pre.src = ""; window.__pre = null; } return; }
    if (window.__preId === nxt.yt_id) return;
    if (!window.__pre) window.__pre = document.createElement("video");
    window.__pre.preload = "auto";
    window.__pre.src = "/media/" + nxt.yt_id + ".mp4";
    window.__preId = nxt.yt_id;
    window.__pre.load();
  } catch (e) {}
}
function poll() {
  var t0 = Date.now();
  var x = new XMLHttpRequest();
  x.open("GET", "/state?since=" + lastSeq, true);
  x.onreadystatechange = function () {
    if (x.readyState !== 4) return;
    if (x.status !== 200) return;        
    try {
      var r = JSON.parse(x.responseText);
      lastSeq = r.seq || lastSeq;
      if (r.state && typeof r.state.usersOnline === "number") {
        state = state || r.state;
        var on = r.state.usersOnline;
        var ms = Date.now() - t0;
        setStatus("st-on", "● online · " + ms + "ms · " + on + (on === 1 ? " pessoa" : " pessoas"));
        var onPill = document.getElementById("online");
        if (onPill) onPill.textContent = on + " online";
      }
      if (!r.changed) return;            
      if (r.state) { state = r.state; render(); blinkEye(); }
      if (r.now) {
        var same = state.now && state.now.songId === r.now.songId;
        if (!same) {                     
          state = state || {}; state.now = r.now; playNow(r.now);
        } else {

          if (state.now) {
            state.now.progress = r.now.progress;
            if (r.now.lyrics && r.now.lyrics !== state.now.lyrics) {
              state.now.lyrics = r.now.lyrics;
              lrc = parseLrc(r.now.lyrics);
            }
          }
          if (r.phase === "voting" && (!state || state.phase !== "voting")) {
            state.phase = "voting"; voteStart = Date.now();
            document.getElementById("votebanner").style.display = "";
          }
        }
      } else if (r.phase === "idle" && state && state.now) {
        state = r.state; render();
      }
    } catch (e) {}
  };
  x.send(null);
}
document.getElementById("updatebtn").onclick = () => {       
  if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      for (var i = 0; i < regs.length; i++) regs[i].unregister();
      if (window.caches && caches.keys) caches.keys().then(function (ks) {
        for (var i = 0; i < ks.length; i++) caches.delete(ks[i]);
        location.reload(true);
      });
      else location.reload(true);
    }).catch(function () { location.reload(true); });
  } else location.reload(true);
};
var showLrc = false;                                   
document.getElementById("lyrics").style.display = "none";
document.getElementById("tgl-lrc").textContent = "🅐 legenda ✗";
document.getElementById("tgl-lrc").onclick = () => {
  showLrc = !showLrc;
  document.getElementById("lyrics").style.display = showLrc ? "" : "none";
  document.getElementById("tgl-lrc").textContent = showLrc ? "🅐 legenda ✓" : "🅐 legenda ✗";
};
document.getElementById("fsbtn").onclick = function () { goFullscreen(); };
var hudOn = true;
document.getElementById("hudbtn").onclick = function () {
  hudOn = !hudOn;
  if (hudOn) { document.body.classList.remove("hud-off"); this.innerHTML = iconHtml("eyeoff", 15); }
  else { document.body.classList.add("hud-off"); this.innerHTML = iconHtml("eye", 15); }
};
document.getElementById("playnext").onclick = () => send("playNext");
document.getElementById("playlast").onclick = () => send("playLast");
document.getElementById("skip").onclick = () => send("skip");
function toggleLrcRemote() {
  document.getElementById("tgl-lrc").click();
}
document.getElementById("closevote").onclick = () => send("votingDone");

var voteStart = 0;
setInterval(() => {
  if (state && state.phase === "voting") {
    if (!voteStart) voteStart = Date.now();
    var left = Math.max(0, 15 - Math.floor((Date.now() - voteStart) / 1000));
    document.getElementById("vsec").textContent = left;
    var b = document.getElementById("vsec15");
    if (b) b.textContent = left;
    var c = document.getElementById("votecount");
    if (c) c.textContent = "🗳 " + left;
    } else { voteStart = 0; }
}, 500);
