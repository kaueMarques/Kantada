const WS_SCHEME = location.protocol === "https:" ? "wss://" : "ws://";
const ws = new WebSocket(WS_SCHEME + location.host + "/ws?t=" + encodeURIComponent(localStorage.getItem("kantada-token") || ""));
let state = null, myName = localStorage.getItem("kantada-name") || "";
var hint = document.getElementById("httphint");
if (hint && location.protocol === "https:") hint.style.display = "";
let myVotes = {}, stream = null, proc = null, actx = null;

function send(type, extra) { if (ws.readyState === 1) ws.send(JSON.stringify({ type, ...extra })); }
ws.binaryType = "arraybuffer";
ws.onopen = () => {
  if (myName) enter(myName);
};
ws.onclose = ev => {
  if (ev.code === 4001) { location.href = "/login"; return; }
  setTimeout(() => location.reload(), 2000);      // reconexão simples no mobile
};

ws.onmessage = ev => {
  if (ev.data instanceof ArrayBuffer) return;      // mobile não recebe áudio
  const m = JSON.parse(ev.data);
  if (m.type === "room") {
    state = m.state; render();
    if (myName) { document.getElementById("login").style.display = "none"; document.getElementById("app").style.display = ""; }
  }
  else if (m.type === "chat" || m.type === "sys") chatAdd(m.type === "sys" ? `<span class="sys">${m.text}</span>` : `<b>${m.name}:</b> ${m.text.replace(/</g, "&lt;")}`);
  else if (m.type === "votes") document.getElementById("vsum").textContent = m.sum;
  else if (m.type === "now") {
    document.getElementById("nowbar").style.display = "";
    document.getElementById("nowbar-title").textContent = `${m.now.title} — ${m.now.artist || ""}`;
    document.getElementById("nowbar-sub").textContent = m.now.singer ? `${m.now.singer} está cantando` : "toca já já";
    window.__mLrc = (m.now.lyrics || "").trim() ? m.now.lyrics : null;
    renderMicLyrics();
    document.getElementById("mlyricsbtn").style.display = window.__mLrc ? "" : "none";
    document.getElementById("mlyrics").style.display = "none";
    chatAdd(`<b>🎵 agora:</b> ${m.now.title} — ${m.now.artist || ""}`);
  }
  else if (m.type === "result") document.getElementById("nowbar").style.display = "none";
  else if (m.type === "phase" && m.phase === "voting") {
    document.getElementById("votewrap").style.display = "";
    clearInterval(window.__mvsec);
    var left = m.secs || 15;
    document.getElementById("mvsec").textContent = left;
    window.__mvsec = setInterval(function () {
      left--;
      document.getElementById("mvsec").textContent = Math.max(0, left);
      if (left <= 0) clearInterval(window.__mvsec);
    }, 1000);
  }
  else if (m.type === "dlProgress") {
    if (m.pct < 0) { chatAdd('<span class="sys">⚠️ download falhou</span>'); window.__dlDone = null; }
    else if (m.pct >= 100 && window.__dlDone !== m.ytId) {
      window.__dlDone = m.ytId;
      chatAdd('<span class="sys">✅ música baixada</span>');
    }
  }
  else if (m.type === "result") { chatAdd(`<b>🏆 ${m.title}</b> nota ${m.sum} (${m.count} votos)`); document.getElementById("votewrap").style.display = "none"; }
  else if (m.type === "yourTeam") pickTeamVisual(m.team);
  else if (m.type === "proposal") showPopup(m);
  else if (m.type === "gameMode") {
    document.getElementById("popup").style.display = "none";
    chatAdd(`<span class="sys">🎮 modo: ${m.mode.toUpperCase()}</span>`);
  }
  else if (m.type === "sys") {
    chatAdd(`<span class="sys">${m.text}</span>`);
    var dl = document.getElementById("dlstatus");
    if (dl && /baixando|download/.test(m.text)) dl.textContent = m.text;
    if (dl && /tocando agora|falhou/.test(m.text)) dl.textContent = "";
  }
  else if (m.type === "reload") location.reload();
  else if (m.type === "err") chatAdd(`<span class="sys">⚠️ ${m.text}</span>`);
};

function enter(name) {
  try { document.documentElement.requestFullscreen().catch(() => {}); } catch {}   // gesture de "entrar" permite fullscreen no celular
  myName = name;
  localStorage.setItem("kantada-name", name);
  send("hello", { role: "guest", name });
}
document.getElementById("nameform").onsubmit = e => {
  e.preventDefault(); enter(document.getElementById("namein").value.trim());
};

function proposeMode(mode) { send("proposeMode", { mode }); chatAdd(`<span class="sys">proposta enviada…</span>`); }
function showPopup(pr) {
  const el = document.getElementById("popup");
  if (!pr.mode) { el.style.display = "none"; return; }
  el.style.display = "";
  el.innerHTML = `<h3>${pr.by} propôs: ${pr.mode.toUpperCase()} 🎮</h3>
    <p class="muted">aceita jogar nesse modo?</p>
    <button class="sec" onclick="modeVote(true)">aceitar ✅</button>
    <button class="ghost" onclick="modeVote(false)">recusar ❌</button>`;
}
function modeVote(accept) { send("modeVote", { accept }); }
function pickTeam(t) {
  send("pickTeam", { team: t });
  document.getElementById("btna").style.outline = t === "a" ? "3px solid var(--accent)" : "";
  document.getElementById("btnb").style.outline = t === "b" ? "3px solid var(--accent)" : "";
}
function toggleRotation() {
  const inq = state.rotation.includes(myName);
  send("beRotation", { on: !inq });
  document.getElementById("rotbtn").textContent = inq ? "🎤 entrar na fila dos cantores" : "🚪 sair da fila dos cantores";
  window.toast(inq ? "🚪 você saiu da fila dos cantores" : "🎤 você entrou na fila dos cantores");
}
function float(emoji) { send("float", { emoji }); window.toast(emoji + " enviado!"); }
window.float = float;
function pickTeamVisual(teamName) {
  document.getElementById("btna").style.outline = teamName === state && state.teams.a ? "3px solid var(--accent)" : "";
  document.getElementById("btnb").style.outline = teamName === state && state.teams.b ? "3px solid var(--accent)" : "";
  document.getElementById("myteam").textContent = `seu time: ${teamName}`;
}
function render() {
  document.getElementById("online").textContent = `${state.usersOnline} online`;
  document.getElementById("teama").textContent = state.teams.a;
  document.getElementById("teamb").textContent = state.teams.b;
  document.getElementById("scorea").textContent = state.teams.scores[state.teams.a];
  document.getElementById("scoreb").textContent = state.teams.scores[state.teams.b];
  document.getElementById("rotationline").textContent = state.rotation.length ? `Próximos: ${state.rotation.slice(0, 4).join(" → ")}` : "ninguém na fila ainda";
    var isTurn = state.now && state.now.singer === myName;
    var micLbl = document.getElementById("miclbl");
    if (micLbl) micLbl.textContent = isTurn
      ? "🎤 é a sua vez!"
      : (state.now && state.now.singer ? "microfone livre só na vez de " + state.now.singer : "microfone do telão");
    var micBox = document.getElementById("mic");
    if (micBox) {
      if (!isTurn && micBox.checked) { micBox.checked = false; stopMic(); }
      micBox.disabled = !isTurn;
      var mb = document.getElementById("micbtn");
      if (mb && !isTurn && mb.textContent.indexOf("desligar") >= 0) mb.textContent = "ligar minha voz";
    }
    document.getElementById("rotbtn").textContent = state.rotation.includes(myName) ? "🚪 sair da fila dos cantores" : "🎤 entrar na fila dos cantores";
  document.getElementById("queue").innerHTML = state.queue.map(s =>
    `<li class="qcard">
      <div class="qmain"><b>${s.title}</b><br><i class="muted">${s.artist} · por ${s.added_by}</i></div>
      <button class="mini play" onclick="playNow(${s.id})">${window.iconHtml ? window.iconHtml("play", 13) : ""} tocar</button>
    </li>`).join("") || `<li class="muted">fila vazia, seja o primeiro!</li>`;
window.loadCached = () => {
  fetch("/cached").then(r => r.json()).then(list => {
    var ul = document.getElementById("cachedlist");
    ul.innerHTML = list.length ? list.map(s =>
      `<li class="qcard">
        <div class="qmain"><b>${s.title}</b><br><i class="muted">${s.artist || ""} · ${(s.size / 1048576).toFixed(0)} MB</i></div>
        <button class="mini play" onclick="playCached('${s.id}','${(s.title || "").replace(/'/g, "\\'")}','${(s.artist || "").replace(/'/g, "\\'")}')">${window.iconHtml ? window.iconHtml("play", 13) : ""} tocar</button>
      </li>`).join("") : "<li class='muted'>nada baixado ainda</li>";
  }).catch(() => {});
};
window.playCached = (ytId, title, artist) => {
  send("playCached", { yt_id: ytId, title: title, artist: artist });
  window.toast("🎵 " + (title || "").slice(0, 40) + " tocando do cache!");
};
window.playNow = id => send("playNow", { id });
window.toggleMLyrics = () => {
  var box = document.getElementById("mlyrics"), btn = document.getElementById("mlyricsbtn");
  if (box.style.display === "none") {
    var lines = (window.__mLrc || "").split("\n").filter(Boolean)
      .map(l => l.replace(/^\[[^\]]*\]\s*/, "").trim()).filter(Boolean);
    box.innerHTML = lines.length ? lines.map(l => "<div>" + l.replace(/</g, "&lt;") + "</div>").join("") : "<i class='muted'>sem letra disponível</i>";
    box.style.display = "";
    btn.textContent = "esconder letra";
  } else { box.style.display = "none"; btn.textContent = "ver letra"; }
};
  document.getElementById("votewrap").style.display = state.phase === "voting" ? "" : "none";
  if (state.phase === "voting" && state.now)
    document.getElementById("votetitle").textContent = `${state.now.title} — ${state.now.artist || ""}`;
  document.querySelectorAll("#stars button").forEach((b, i) => b.classList.toggle("on", (myVotes[state.now && state.now.songId] || 0) >= i + 1));
}

document.getElementById("sform").onsubmit = function (e) {
  e.preventDefault();
  const q = document.getElementById("qin").value.trim();
  const ul = document.getElementById("results");
  ul.innerHTML = "<li class='muted'>procurando na praia…</li>";
  fetch("/search?q=" + encodeURIComponent(q)).then(x => x.json()).catch(() => []).then(r => {
  ul.innerHTML = r.map(t =>
    `<li class="row"><img src="${t.artwork || "/crab.svg"}" alt="">
      <span style="flex:1">${t.title}<br><i class="muted">${t.artist}</i></span>
      <button class="sec" onclick="queueSong('${t.id}','${esc(t.title)}','${esc(t.artist)}')">${window.iconHtml ? window.iconHtml("plus", 14) : ""} fila</button></li>`).join("")
    || "<li class='muted'>nada encontrado 😕 cola o link do YouTube aí embaixo</li>";
  });
};
window.esc = s => (s || "").replace(/'/g, "\\'").replace(/"/g, "");
window.toast = msg => {
  var el = document.getElementById("toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add("on");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("on"), 2200);
};
document.querySelectorAll("button").forEach(function (b) {
  b.addEventListener("click", function () { b.style.transform = "scale(.96)"; setTimeout(function () { b.style.transform = ""; }, 120); });
});
window.queueSong = (trackId, title, artist) => {
  send("addSong", { trackId, title, artist });
  window.toast("🎵 " + (title || "").slice(0, 40) + " enviada pra fila!");
};
var addform = document.getElementById("addform");
if (addform) addform.onsubmit = e => {
  e.preventDefault();
  const yt = document.getElementById("ytin").value.trim(), t = document.getElementById("yttitle").value.trim();
  if (yt) { send("addSong", { yt_id: yt, title: t }); window.toast("⬇ baixando " + (t || "vídeo") + " do YouTube…"); }
  document.getElementById("ytin").value = "";
};
var ytpen = document.getElementById("ytpen");
if (ytpen) ytpen.onclick = () => window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(document.getElementById("qin").value || "karaoke")}`, "_blank");

document.querySelectorAll("#stars button").forEach(b => b.onclick = () => {
  if (!state && state.now) return;
  myVotes[state.now.songId] = +b.dataset.v;
  send("vote", { value: +b.dataset.v });
  render();
});

document.getElementById("mic").onchange = function (e) {
  if (e.target.checked) {
    if (stream && stream.active) { startMic(); document.getElementById("micstatus").textContent = "transmitindo áudio ao telão 🎙️"; return; }
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then(function (media) {
        stream = media;
        startMic();
        document.getElementById("micstatus").textContent = "transmitindo áudio ao telão 🎙️";
      })
      .catch(function (err) {
        e.target.checked = false;
        document.getElementById("micstatus").textContent = "sem permissão de microfone: " + err.message;
      });
    return;
  }
  stopMic();
};
function stopMic() {
  if (stream) {
    if (proc) proc.disconnect();
    stream.getTracks().forEach(function (t) { t.stop(); });
    stream = null; send("beSinger", { on: false });
    document.getElementById("micstatus").textContent = "";
  }
}
function startMic() {
  {
      actx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
      var src = actx.createMediaStreamSource(stream);
      proc = actx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = function (ev) {
        var f32 = ev.inputBuffer.getChannelData(0);
        var i16 = new Int16Array(f32.length);
        for (var i = 0; i < f32.length; i++) i16[i] = Math.max(-32768, Math.min(32767, f32[i] * 32767));
        if (ws.readyState === 1) ws.send(i16.buffer, { binary: true });
      };
      src.connect(proc); proc.connect(actx.destination);
      send("beSinger", { on: true });
  }
}
 function skipVote() { send("skipVote"); window.toast("voto pra pular contabilizado"); }
 function clearQueue() {
   if (confirm("Limpar toda a fila de músicas?")) { send("clearQueue"); window.toast("🧹 fila limpa!"); }
 }
var lrcOn = true;                       // estado do telão (assume ligado)
var micLyrOn = false;
window.toggleMicLyrics = function () {
  micLyrOn = !micLyrOn;
  document.getElementById("miclyrbtn").textContent = micLyrOn ? "esconder letra" : "ver letra";
  renderMicLyrics();
};
function renderMicLyrics() {
  var box = document.getElementById("miclyrics");
  if (!box) return;
  var on = micLyrOn && document.getElementById("tab-mic").style.display !== "none";
  box.style.display = on ? "" : "none";
  if (!on) return;
  var lines = (window.__mLrc || "").split("\n").filter(Boolean)
    .map(l => l.replace(/^\[[^\]]*\]\s*/, "").trim()).filter(Boolean);
  box.innerHTML = lines.length ? lines.map(l => "<div>" + l.replace(/</g, "&lt;") + "</div>").join("") : "<i class='muted'>sem letra disponível</i>";
}
var pwaEvent = null;
window.addEventListener("beforeinstallprompt", function (e) {
  e.preventDefault();
  pwaEvent = e;
  var b = document.getElementById("pwaBtn");
  if (b) b.style.display = "";
});
window.installPwa = function () {
  var b = document.getElementById("pwaBtn"), h = document.getElementById("pwahint");
  if (!pwaEvent) {
    if (h) h.style.display = "";
    return;
  }
  pwaEvent.prompt();
  pwaEvent.userChoice.then(function (r) {
    if (r.outcome === "accepted") { if (b) b.style.display = "none"; window.toast("📲 Kantada instalada!"); }
    pwaEvent = null;
  });
};
window.askMicPerm = function () {
  var st = document.getElementById("micstatus2");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    st.textContent = "⚠️ este navegador não suporta microfone (use HTTPS ou o app do PWA)";
    return;
  }
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then(function (media) {
    stream = media;                          // guarda a stream para o "ligar minha voz" reutilizar
    st.textContent = "✅ permissão liberada — toque em ligar minha voz";
    document.getElementById("micbtn").focus();
  }).catch(function (err) {
    st.textContent = "permissão negada: " + err.message + " (libere nas configurações do site)";
  });
};
window.toggleVoice = function () {
  var b = document.getElementById("micbtn"), st = document.getElementById("micstatus2");
  var box = document.getElementById("mic");
  if (box.checked) { box.checked = false; box.dispatchEvent(new Event("change")); b.textContent = "ligar minha voz"; return; }
  box.checked = true;
  box.dispatchEvent(new Event("change"));
  b.textContent = "desligar minha voz";
  st.textContent = "sua voz vai pro telão quando for a sua vez 🎤";
};
function toggleLrc() {
  lrcOn = !lrcOn;
  send("tglLrc");
  var b = document.getElementById("lgbtn");
  b.innerHTML = (window.iconHtml ? window.iconHtml("captions", 15) : "") + (lrcOn ? " desligar legenda do telão" : " ligar legenda do telão");
  window.toast(lrcOn ? "🅐 legenda ligada" : "🅐 legenda desligada");
}
function fxLabel(name) {
  return (name || "efeito")
    .replace(/^ui-/, "")
    .replace(/loader-\d+/g, "")
    .replace(/-(?:\d+|92457|220793|249942|584803|267364)$/g, "")
    .replace(/(?:-?92457|-?220793|-?249942|-?584803|-?267364)/g, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b(y2mate|mp3cut|w+)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim().slice(0, 34) || "efeito";
}
function loadFx() {
  fetch("/fx?q=rodrigo faro").then(x => x.json()).catch(() => []).then(list => {
    var box = document.getElementById("fxlist");
    if (!list.length) { box.textContent = "efeitos indisponíveis agora"; return; }
    box.innerHTML = "";
    var sel = document.createElement("select");
    sel.id = "fxsel";
    list.forEach(function (fx) {
      var o = document.createElement("option");
      o.value = fx.src;
      o.textContent = fxLabel(fx.name);
      sel.appendChild(o);
    });
    var b = document.createElement("button");
    b.className = "sec"; b.style.width = "100%"; b.style.marginTop = ".4rem";
    b.textContent = "tocar efeito";
    b.onclick = function () {
      var src = sel.value;
      var name = sel.options[sel.selectedIndex].textContent;
      send("fx", { src: src, name: name });
      b.textContent = "tocando…";
      setTimeout(function () { b.textContent = "tocar efeito"; }, 1200);
    };
    box.appendChild(sel); box.appendChild(b);
  });
}
loadFx();
function chatAdd(html) {
  const c = document.getElementById("chat");
  c.insertAdjacentHTML("beforeend", `<div>${html}</div>`); c.scrollTop = 1e9;
}
var tabs = document.querySelectorAll("#tabs button");
for (var i = 0; i < tabs.length; i++) tabs[i].onclick = function () {
  document.querySelectorAll("#tabs button").forEach(function (b) { b.classList.remove("on"); });
  this.classList.add("on");
  document.getElementById("tab-buscar").style.display = this.dataset.tab === "buscar" ? "" : "none";
  document.getElementById("tab-fila").style.display = this.dataset.tab === "fila" ? "" : "none";
  document.getElementById("tab-mic").style.display = this.dataset.tab === "mic" ? "" : "none";
  document.getElementById("tab-times").style.display = this.dataset.tab === "times" ? "" : "none";
  if (this.dataset.tab === "mic") renderMicLyrics();
  document.getElementById("tab-cache").style.display = this.dataset.tab === "cache" ? "" : "none";
  document.getElementById("tab-interat").style.display = this.dataset.tab === "interat" ? "" : "none";
  if (this.dataset.tab === "cache") loadCached();
  document.getElementById("tab-chat").style.display = this.dataset.tab === "chat" ? "" : "none";
};
document.getElementById("floatform").onsubmit = e => {
  e.preventDefault();
  const v = document.getElementById("floatin").value.trim();
  if (v) { send("floatMsg", { text: v }); document.getElementById("floatin").value = ""; }
};
document.getElementById("chatform").onsubmit = e => {
  e.preventDefault();
  const v = document.getElementById("chatin").value.trim();
  if (v) { send("chat", { text: v }); document.getElementById("chatin").value = ""; }
};
