var token = sessionStorage.getItem("kMestre");
var ws = null, sysOn = false;

function send(type, extra) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(Object.assign({ type: type }, extra || {}))); }
function connect() {
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws?t=" + encodeURIComponent(token) + "&role=host");
  ws.onopen = function () {
    send("hello", { role: "host" });
    send("sysState");
  };
  ws.onmessage = function (ev) {
    var m = JSON.parse(ev.data);
    if (m.type === "sysState") setSys(m.on);
    else if (m.type === "room") render(m.state);
    else if (m.type === "chat" || m.type === "sys") chatAdd(m.type === "sys" ? '<span class="sys">' + m.text + "</span>" : "<b>" + m.name + ":</b> " + m.text);
    else if (m.type === "gameMode") chatAdd('<span class="sys">modo: ' + m.mode + "</span>");
  };
  ws.onclose = function (ev) {
    if (ev.code === 4001) { location.reload(); return; }
    setTimeout(connect, 2000);
  };
}
function setSys(on) {
  sysOn = on;
  document.getElementById("st").textContent = on ? "on" : "off";
  document.getElementById("sysbtn").textContent = on ? "desativar sistema" : "ativar sistema";
  var line = document.getElementById("sysline");
  if (line) {
    line.textContent = on ? "✅ sistema LIGADO — telão e celulares ativos" : "⛔ sistema DESLIGADO — toque em ativar";
    line.style.color = on ? "#166534" : "#c0392b";
  }
}
function forceUpdate() {                  // reativa e manda a TV recarregar pegando updates
  if (!sysOn) send("toggleSys");
  send("forceUpdate");
}
function toggleSys() { send("toggleSys"); }
function wipeAll() { if (confirm("Zerar a festa inteira? (fila, jogadores, placar, mídia)")) send("wipeAll"); }
function render(s) {
  if (!s.teams) return;
  document.getElementById("teama").textContent = s.teams.a;
  document.getElementById("teamb").textContent = s.teams.b;
  document.getElementById("scorea").textContent = s.teams.scores[s.teams.a];
  document.getElementById("scoreb").textContent = s.teams.scores[s.teams.b];
}
function chatAdd(html) {
  var c = document.getElementById("chat");
  c.insertAdjacentHTML("beforeend", "<div>" + html + "</div>");
  c.scrollTop = 1e9;
}
document.getElementById("f").onsubmit = function (e) {
  e.preventDefault();
  fetch("/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "user=" + encodeURIComponent(document.getElementById("user").value) +
          "&pass=" + encodeURIComponent(document.getElementById("pass").value),
  }).then(function (r) { return r.json(); }).then(function (j) {
    if (j.ok) {
      token = j.token;
      sessionStorage.setItem("kMestre", token);
      document.getElementById("login").style.display = "none";
      document.getElementById("painel").style.display = "";
      connect();
    } else document.getElementById("err").style.display = "";
  });
};
if (token) {
  document.getElementById("login").style.display = "none";
  document.getElementById("painel").style.display = "";
  connect();
}
