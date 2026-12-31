"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { WebSocketServer } = require("ws");
const QRCode = require("qrcode");
const { DatabaseSync } = require("node:sqlite");

const PORT = process.env.PORT || 55555;
const YT_API_KEY = process.env.YOUTUBE_API_KEY || "";

const db = new DatabaseSync(path.join(__dirname, "cantada.db"));
db.exec(`
CREATE TABLE IF NOT EXISTS songs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  artist TEXT DEFAULT '',
  mode TEXT DEFAULT 'audio',     -- yt | audio
  yt_id TEXT DEFAULT '',
  audio_url TEXT DEFAULT '',
  artwork TEXT DEFAULT '',
  duration REAL DEFAULT 0,
  lyrics TEXT DEFAULT '',        -- LRC sincronizado
  added_by TEXT DEFAULT '',
  status TEXT DEFAULT 'queued'   -- queued | done
);
CREATE TABLE IF NOT EXISTS votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  song_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  value INTEGER NOT NULL CHECK (value BETWEEN 1 AND 5),
  UNIQUE(song_id, user_id)
);
CREATE TABLE IF NOT EXISTS msgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS party (
  k TEXT PRIMARY KEY, v TEXT NOT NULL
);
`);

const TEAM_A = "Golfinhos 🐬", TEAM_B = "Caranguejos 🦀";
const kv = {
  get(k, d) { const r = db.prepare("SELECT v FROM party WHERE k=?").get(k); return r ? JSON.parse(r.v) : d; },
  set(k, v) { db.prepare("INSERT OR REPLACE INTO party(k,v) VALUES (?,?)").run(k, JSON.stringify(v)); },
};
const state = {
  phase: "idle", now: null, users: new Map(),
  rotation: kv.get("rotation", []),                       // nomes na fila de cantores
  teamOf: new Map(kv.get("teamOf", [])),                  // nome -> time
  scores: { [TEAM_A]: kv.get(TEAM_A, 0), [TEAM_B]: kv.get(TEAM_B, 0) },
  gameMode: kv.get("gameMode", "solo"),                   // solo | competitivo | times
  individual: kv.get("individual", {}),                   // solo: nome -> pontos
  partyScore: kv.get("partyScore", 0),                    // times: pontos da galera toda
  modeVotes: new Map(),                                   // proposta em aberto: nome -> aceitou?
};
let nextUserId = 1;
function saveParty() {
  kv.set("gameMode", state.gameMode);
  kv.set("individual", state.individual);
  kv.set("partyScore", state.partyScore);
  kv.set("rotation", state.rotation);
  kv.set("teamOf", [...state.teamOf]);
  kv.set(TEAM_A, state.scores[TEAM_A]);
  kv.set(TEAM_B, state.scores[TEAM_B]);
}

function broadcast(obj) {
  touchState();
  if (state.sysOff && !["sysState", "sys", "room", "chat", "gameMode"].includes(obj.type)) return;
  const raw = JSON.stringify(obj);
  for (const ws of state.users.keys()) ws.send(raw);
}
function touchState() { state.seq = (state.seq || 0) + 1; }
function roomState() {
  const queue = db.prepare("SELECT id,title,artist,added_by,mode FROM songs WHERE status='queued' ORDER BY id").all();
  let votes = null;
  if (state.phase === "voting" && state.now)
    votes = db.prepare("SELECT COALESCE(SUM(value),0) s, COUNT(*) n FROM votes WHERE song_id=?").get(state.now.songId);
  const top = Object.entries(state.individual).sort((x, y) => y[1] - x[1]).slice(0, 3);
  return { phase: state.phase, now: state.now, queue, votes, usersOnline: state.users.size,
    rotation: state.rotation, teams: { a: TEAM_A, b: TEAM_B, scores: state.scores },
    gameMode: state.gameMode, top, partyScore: state.partyScore,
    proposal: state.modeVotes.size ? { votes: [...state.modeVotes], total: state.users.size - 1 } : null };
}
function pushFull(ws, user) {
  ws.send(JSON.stringify({ type: "room", state: roomState() }));
  if (user && state.teamOf.get(user.name)) ws.send(JSON.stringify({ type: "yourTeam", team: state.teamOf.get(user.name) }));
}

async function jget(url) {
  const r = await fetch(url, { headers: { "User-Agent": "KantadaDaGalera/1.0" }, signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
function ytSearch(q) {
  return new Promise(res => {
    const p = require("child_process").spawn("yt-dlp", [
      "ytsearch10:" + q, "--flat-playlist", "--no-warnings", "--print", "%(id)s\t%(title)s\t%(channel)s",
    ], { stdio: ["ignore", "pipe", "ignore"] });
    let buf = "";
    p.stdout.on("data", d => { buf += d; });
    p.on("close", () => {
      const items = buf.split("\n").map(l => l.split("\t")).filter(a => a[0] && /^[A-Za-z0-9_-]{11}$/.test(a[0]))
        .map(a => ({ id: `yt:${a[0]}`, title: a[1], artist: a[2] || "YouTube" }));
      res(items);
    });
    p.on("error", () => res([]));
    setTimeout(() => { try { p.kill(); } catch {} res([]); }, 20000);
  });
}
async function searchMusic(q) {
  const link = q.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|embed\/))([A-Za-z0-9_-]{11})/);
  if (link) {                                     // link colado na busca: caça esse vídeo direto
    const id = link[1];
    return ytSearch(`https://www.youtube.com/watch?v=${id}`)
      .then(l => {
        const hit = l.filter(x => x.id === `yt:${id}`);
        return hit.length ? hit : [{ id: `yt:${id}`, title: "Vídeo do YouTube", artist: "YouTube" }];
      });
  }
  const yt = await ytSearch(q);
  if (yt.length) return yt;
  const it = await jget(`https://itunes.apple.com/search?media=music&limit=10&term=${encodeURIComponent(q)}`);
  return (it.results || []).map(t => ({
    id: `it:${t.trackId}`,
    title: t.trackName, artist: t.artistName,
    audio_url: t.previewUrl, artwork: (t.artworkUrl100 || "").replace("100x100", "300x300"),
    duration: t.trackTimeMillis ? t.trackTimeMillis / 1000 : 0,
  }));
}
async function fetchLrc(title, artist) {
  const clean = title.replace(/\s*\([^)]*\)/g, "").trim();
  const split = clean.includes(" - ") ? clean.split(/\s+-\s+/) : [];
  const t2 = split.length === 2 ? split[1].trim() : clean.replace(/\s*-\s*.+$/, "").trim();
  const a2 = split.length === 2 ? split[0].trim() : artist;
  const tries = [
    `https://lrclib.net/api/search?track_name=${encodeURIComponent(t2)}&artist_name=${encodeURIComponent(a2)}`,
    `https://lrclib.net/api/search?track_name=${encodeURIComponent(t2)}&artist_name=${encodeURIComponent(artist)}`,
    `https://lrclib.net/api/search?track_name=${encodeURIComponent(clean)}&artist_name=${encodeURIComponent(artist)}`,
    `https://lrclib.net/api/search?q=${encodeURIComponent(t2 + " " + a2)}`,
    `https://lrclib.net/api/search?q=${encodeURIComponent(t2)}`,
  ];
  for (const u of tries) {
    try {
      const d = await jget(u);
      const hit = (Array.isArray(d) ? d : []).find(x => x.syncedLyrics);
      if (hit) return hit.syncedLyrics;
    } catch {}
  }
  return "";
}
async function resolveTrack(q) {   // lrc na hora do add (fila pode ficar pronta com legenda)
  if (q.startsWith("yt:")) {
    const yt_id = q.slice(3);
    return { mode: "yt", yt_id };
  }
  const it = await jget(`https://itunes.apple.com/lookup?id=${q.slice(3)}`);
  const t = (it.results || [])[0];
  if (!t) throw new Error("faixa não encontrada");
  const lyrics = await fetchLrc(t.trackName, t.artistName);
  return {
    mode: "audio", audio_url: t.previewUrl,
    artwork: (t.artworkUrl100 || "").replace("100x100", "300x300"),
    duration: t.trackTimeMillis ? t.trackTimeMillis / 1000 : 0,
    lyrics,
  };
}

const DIST = path.join(__dirname, "dist");
const ADMIN = { user: process.env.ADMIN_USER || "kaue", pass: process.env.ADMIN_PASS || "" };
function isUnlocked(token) {
  if (!token) return false;
  try {
    const i = token.indexOf(".");
    if (i < 0) return false;
    const ts = token.slice(0, i), sig = token.slice(i + 1);
    const expected = require("crypto").createHash("sha256").update(ADMIN.pass + ts).digest("hex").slice(0, 24);
    return sig === expected;                       // token persistente: sem expiração
  } catch { return false; }
}
const MEDIA = path.join(__dirname, "media");
const FXDIR = path.join(MEDIA, "fx");
fs.mkdirSync(FXDIR, { recursive: true });
const downloading = new Set();
const DL_CAP = 10;                       // baixa as 10 primeiras da fila; o resto entra em sequência
const MEDIA_MAX = 5 * 1024 ** 3;         // pasta de mídia: teto de 5 GB
const MEDIA_SOFT = 4.5 * 1024 ** 3;      // aos 4.5 GB apaga o mais antigo
function pruneMedia() {                            // apaga o mais antigo quando passa do teto
  const keep = new Set();
  if (state.now && state.now.yt_id) keep.add(state.now.yt_id);
  for (const id of queueIds(10)) keep.add(id);
  let files = fs.readdirSync(MEDIA).filter(f => f.endsWith(".mp4")).map(f => {
    const st = fs.statSync(path.join(MEDIA, f));
    return { f, id: f.replace(/\.mp4$/, ""), t: st.mtimeMs, size: st.size };
  }).filter(x => !downloading.has(x.id));
  let total = files.reduce((a, x) => a + x.size, 0);
  for (const f of fs.readdirSync(MEDIA)) {
    const id = f.replace(/\.mp4$/, "");
    if (!keep.has(id) && !downloading.has(id) && total > MEDIA_SOFT) {
      const st = fs.statSync(path.join(MEDIA, f));
      try { fs.unlinkSync(path.join(MEDIA, f)); total -= st.size; } catch {}
    }
  }
  for (const x of files.sort((a, b) => a.t - b.t)) {
    if (total <= MEDIA_SOFT) break;
    if (keep.has(x.id)) continue;
    try { fs.unlinkSync(path.join(MEDIA, x.f)); total -= x.size; } catch {}
  }
}
function queueIds(n) {
  return db.prepare(`SELECT yt_id FROM songs WHERE status='queued' AND yt_id != '' ORDER BY id LIMIT ${n | 0}`).all().map(r => r.yt_id);
}
setInterval(() => {                                // mantém as primeiras DL_CAP da fila baixadas
  if (state.phase === "singing" || state.phase === "voting") return;
  for (const id of queueIds(DL_CAP)) if (!downloading.has(id) && !fs.existsSync(path.join(MEDIA, id + ".mp4"))) {
    downloadYt(id).then(() => pruneMedia());
    break;                                         // um por vez, em sequência
  }
}, 8000);
function downloadYt(ytId) {                       // baixa mp4 e devolve caminho quando pronto
  const out = path.join(MEDIA, `${ytId}.mp4`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (downloading.has(ytId)) return new Promise(res => {
    const t = setInterval(() => { if (fs.existsSync(out)) { clearInterval(t); res(out); } }, 1000);
    setTimeout(() => { clearInterval(t); res(fs.existsSync(out) ? out : null); }, 120_000);
  });
  downloading.add(ytId);
  return new Promise(res => {
    let lastPct = -1, buf = "";
    const p = require("child_process").spawn("yt-dlp", [
      "-f", "bv*[height<=720][vcodec^=avc1][profile<=Main][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4][vcodec^=avc1]/bv*[height<=720][vcodec^=avc1]+ba/b[height<=720][vcodec^=avc1]/bv*[height<=720]+ba/b",
      "--newline", "--merge-output-format", "mp4", "-o", out, `https://youtu.be/${ytId}`,
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const onLine = d => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const line of lines) {
        const m = line.match(/(\d{1,3})+(?:\.\d)?%/);
        if (m) {
          const pct = Math.min(99, parseInt(m[1], 10));
          if (pct >= lastPct + 5) { lastPct = pct; broadcast({ type: "dlProgress", ytId, pct }); }
        }
      }
    };
    p.stdout.on("data", onLine);
    p.stderr.on("data", onLine);
    p.on("close", code => {
      downloading.delete(ytId);
      if (code !== 0) { broadcast({ type: "dlProgress", ytId, pct: -1 }); return res(null); }
      const tmp = path.join(MEDIA, `__fs_${ytId}.mp4`);
      const fx = require("child_process").spawn("ffmpeg", ["-y", "-i", out, "-c", "copy", "-movflags", "+faststart", tmp], { stdio: ["ignore", "ignore", "ignore"] });
      fx.on("close", fc => {
        if (fc === 0) { try { fs.renameSync(tmp, out); } catch (e) {} }
        else { try { fs.unlinkSync(tmp); } catch (e) {} }
        broadcast({ type: "dlProgress", ytId, pct: 100 });
        res(out);
      });
      fx.on("error", () => { broadcast({ type: "dlProgress", ytId, pct: 100 }); res(out); });
    });
    p.on("error", () => { downloading.delete(ytId); res(null); });
  });
}
function nextOnlineSinger() {
  var singer = "", guard = state.rotation.length;
  while (guard-- > 0 && state.rotation.length) {
    var cand = state.rotation.shift();
    var online = [...state.users.values()].some(u => !u.isHost && u.name === cand);
    if (online) { singer = cand; state.rotation.push(cand); break; }
    broadcast({ type: "sys", text: `${cand} não está mais na praia — fila anda` });
  }
  if (!singer && state.rotation.length) { singer = state.rotation.shift(); state.rotation.push(singer); }
  saveParty();
  return singer;
}
const crabGlyph = fs.readFileSync(path.join(__dirname, "public", "crab.svg"), "utf8")
  .replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".ico": "image/x-icon" };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === "/state") {
      const t = url.searchParams.get("t");
      const since = parseInt(url.searchParams.get("since") || "0", 10) || 0;
      const rs = roomState();
      const payload = { seq: state.seq || 0, phase: rs.phase, changed: (state.seq || 0) > since };
      if (payload.changed) payload.state = rs;
      if (state.now && (rs.phase === "singing" || rs.phase === "voting")) {
        payload.now = { songId: state.now.songId, title: state.now.title, artist: state.now.artist,
          singer: state.now.singer, mode: state.now.mode, media_url: state.now.media_url,
          audio_url: state.now.audio_url, lyrics: state.now.lyrics, progress: state.now.progress };
        if (rs.phase === "voting") payload.votes = rs.votes;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
      return res.end(JSON.stringify(payload));
    }
    if (url.pathname === "/cached") {
      const list = fs.readdirSync(MEDIA).filter(f => f.endsWith(".mp4")).map(f => {
        const id = f.replace(/\.mp4$/, "");
        const song = db.prepare("SELECT title,artist FROM songs WHERE yt_id=? ORDER BY id DESC LIMIT 1").get(id) || {};
        return { id, title: song.title || id, artist: song.artist || "", size: fs.statSync(path.join(MEDIA, f)).size };
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(list));
    }
    if (url.pathname === "/qr") {
      const pub = fs.existsSync("/etc/nginx/sites-available/kantada") && url.hostname !== "localhost";
      const base = pub ? `https://${url.hostname}/m` : `http://${lanAddr()}:${PORT}/m`;
      const code = await QRCode.toString(base,
        { type: "svg", margin: 0, errorCorrectionLevel: "H", width: 420, color: { dark: "#0e7490", light: "#00000000" } });
      const cells = code.match(/viewBox="0 0 (\d+) (\d+)"/);
      const size = cells ? Math.max(+cells[1], +cells[2]) : 33;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs><filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#1e6482" flood-opacity=".25"/></filter></defs>
  <rect x="2" y="2" width="96" height="96" rx="12" fill="#fffdf6" stroke="#b9dcea" filter="url(#sh)"/>
  <g transform="translate(9 9) scale(${82 / size})">${code.replace(/^[\s\S]*?<path/, "<path").replace(/<\/svg>[\s\S]*$/, "")}</g>
  <circle cx="50" cy="50" r="11" fill="#fffdf6" stroke="#b9dcea"/>
  <svg x="39" y="39" width="22" height="22" viewBox="0 0 64 64">${crabGlyph}</svg>
</svg>`;
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
      return res.end(svg);
    }
    if (url.pathname.startsWith("/media/")) {          // streaming local com suporte a Range
      const file = path.join(MEDIA, path.basename(url.pathname));
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      const size = fs.statSync(file).size;
      const range = (req.headers.range || "").match(/bytes=(\d*)-(\d*)/);
      const head = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
      if (range) {
        const start = +range[1], end = range[2] ? +range[2] : size - 1;
        res.writeHead(206, { ...head, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
        fs.createReadStream(file, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { ...head, "Content-Length": size });
        fs.createReadStream(file).pipe(res);
      }
      return;
    }
    if (url.pathname === "/fx") {                      // efeitos sonoros de myinstants (busca ao vivo)
      const q = (url.searchParams.get("q") || "").trim();
      const page = await fetch(`https://www.myinstants.com/pt/search/?name=${encodeURIComponent(q || "rodrigo faro")}`,
        { headers: { "User-Agent": "Mozilla/5.0" } }).then(r => r.text());
      const seen = new Set(), list = [];
      const re = /play\('([^']+\.mp3)',\s*'[^']*',\s*'([^']*)'/g;
      let m;
      while ((m = re.exec(page))) {
        const name = (m[2] || decodeURIComponent(m[1].split("/").pop())).slice(0, 40);
        const src = new URL(m[1], "https://www.myinstants.com").href;
        if (!seen.has(src)) { seen.add(src); list.push({ name, src }); }
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify(list.slice(0, 12)));
    }
    if (url.pathname.startsWith("/fxcache/")) {        // mp3 de efeito já baixado
      const file = path.join(FXDIR, path.basename(url.pathname));
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=31536000" });
      fs.createReadStream(file).pipe(res);
      return;
    }
    if (url.pathname === "/login" && req.method === "POST") {
      let body = "";
      req.on("data", c => { body += c; if (body.length > 200) req.destroy(); });
      req.on("end", () => {
        const p = new URLSearchParams(body);
        if (p.get("user") === ADMIN.user && p.get("pass") === ADMIN.pass) {
          const ts = Date.now();
          const tok = ts + "." + require("crypto").createHash("sha256").update(ADMIN.pass + ts).digest("hex").slice(0, 24);
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ ok: true, token: tok }));
        }
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false }));
      });
      return;
    }
    if (url.pathname === "/search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return res.end("[]");
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(await searchMusic(q)));
    }
  let file = url.pathname === "/" ? "host.html" : url.pathname.replace(/^\//, "").replace(/^m$/, "index.html").replace(/^login$/, "login.html").replace(/^mestre$/, "mestre.html");
  if (file.includes("..")) { res.writeHead(400); return res.end(); }
  const abs = path.join(DIST, file);
  if (!fs.existsSync(abs)) { res.writeHead(503); return res.end("rode `npm run build` primeiro"); }
    const buf = fs.readFileSync(abs);
    const hashed = /\/assets\//.test(abs);          // arquivos com hash no nome podem viver 1 dia
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(abs)] || "application/octet-stream",
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(buf);
  } catch (e) {
    res.writeHead(500); res.end("areia no motor: " + e.message);
  }
});
function cryptoHash(s) {
  const h = require("crypto").createHash("md5");
  h.update(s);
  return h.digest("hex").slice(0, 12);
}
function lanAddr() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const n of list || []) if (n.family === "IPv4" && !n.internal) return n.address;
  return "localhost";
}

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws, req) => {
  const qs = new URL(req.url, "http://x").searchParams;
  const token = qs.get("t");
  const role = qs.get("role");
  const unlocked = isUnlocked(token);
  // telão conecta sempre (display ativo); host só tem poderes com token; guest exige token
  if (!unlocked && role !== "host") { try { ws.close(4001, "locked"); } catch {} return; }
  const user = { id: nextUserId++, name: "", isHost: unlocked && role !== "guest", isSinger: false };
  state.users.set(ws, user);
  ws.on("message", (data, isBinary) => {
    if (isBinary) return micFrame(data, user);    // PCM do celular -> telão (só quem está na vez)
    let m; try { m = JSON.parse(data); } catch { return; }
    user.chain = (user.chain || Promise.resolve())          // ordem garantida: addSong termina antes do playNext
      .then(() => handle(m, ws, user))
      .catch(e => { try { ws.send(JSON.stringify({ type: "err", text: e.message })); } catch {} });
  });
  ws.on("close", () => { state.users.delete(ws); broadcast({ type: "room", state: roomState() }); });
});

async function handle(m, ws, user) {
  switch (m.type) {
    case "hello": {
      user.name = (m.name || "").slice(0, 24) || (user.isHost ? "telão" : "anônimo da praia");
      if (user.isHost && state.now) { ws.send(JSON.stringify({ type: "now", now: state.now, phase: state.phase })); if (state.now.progress) ws.send(JSON.stringify({ type: "seek", songId: state.now.songId, t: state.now.progress })); }
      if (!user.isHost && !state.rotation.includes(user.name)) { state.rotation.push(user.name); saveParty(); }
      pushFull(ws, user);
      broadcast({ type: "room", state: roomState() });
      broadcast({ type: "sys", text: `${user.name} entrou na cantada 🌴` });
      break;
    }
    case "playCached": {
      const yt_id = String(m.yt_id || "").slice(0, 24);
      if (!/^[\w-]{11}$/.test(yt_id) || !fs.existsSync(path.join(MEDIA, yt_id + ".mp4"))) break;
      const known = db.prepare("SELECT id FROM songs WHERE yt_id=? ORDER BY id DESC LIMIT 1").get(yt_id);
      const songId = known ? known.id : db.prepare(`INSERT INTO songs(title,artist,mode,yt_id,lyrics,added_by)
        VALUES (?,?,?,?,?,?)`).run(String(m.title || "").slice(0, 120), String(m.artist || "").slice(0, 80),
        "yt", yt_id, await fetchLrc(String(m.title || ""), String(m.artist || "")), user.name).lastInsertRowid;
      broadcast({ type: "sys", text: `${user.name} puxou do cache: ${m.title || yt_id}` });
      if (state.phase === "idle" || !state.now) {
        db.prepare("UPDATE songs SET status='done' WHERE id=?").run(songId);
        state.now = { songId, title: m.title || yt_id, artist: m.artist || "", mode: "media", yt_id,
          audio_url: "", media_url: "/media/" + yt_id + ".mp4", artwork: "", duration: 0,
          lyrics: m.lyrics || "", singer: nextOnlineSinger(), addedBy: user.name };
        state.phase = "singing";
        broadcast({ type: "now", now: state.now, phase: "singing" });
        broadcast({ type: "room", state: roomState() });
      } else {
        db.prepare(`INSERT INTO songs(title,artist,mode,yt_id,lyrics,added_by,status) VALUES (?,?,?,?,?,?,'done')`)
          .run(String(m.title || "").slice(0, 120), String(m.artist || "").slice(0, 80), "yt", yt_id,
               m.lyrics || "", user.name);
        finishSong();
      }
      break;
    }
    case "addSong": {
      let meta = { mode: "yt", yt_id: "" };
      if (m.trackId) meta = await resolveTrack(String(m.trackId));
      else {
        const hit = String(m.yt_id || "").match(/[A-Za-z0-9_-]{11}/);
        if (!hit) throw new Error("link do YouTube inválido");
        meta = { mode: "yt", yt_id: hit[0] };
        if (m.title) meta.lyrics = await fetchLrc(m.title, m.artist || "");
      }
      db.prepare(`INSERT INTO songs(title,artist,mode,yt_id,audio_url,artwork,duration,lyrics,added_by)
                  VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(String(m.title || "").slice(0, 120), String(m.artist || "").slice(0, 80),
             meta.mode, meta.yt_id || "", meta.audio_url || "", meta.artwork || "",
             meta.duration || 0, meta.lyrics || "", user.name);
      const songId = (await db.prepare("SELECT last_insert_rowid() AS id").get()).id;
      if (meta.mode === "yt" && meta.yt_id && !fs.existsSync(path.join(MEDIA, meta.yt_id + ".mp4")))
        downloadYt(meta.yt_id).then(() => pruneMedia());   // baixa já, em background
      broadcast({ type: "songQueued", title: String(m.title || "").slice(0, 60), by: user.name });
      broadcast({ type: "room", state: roomState() });
      if (!state.now && state.phase !== "singing") startNext();   // fila vazia: toca na hora
      if (meta.lyrics === "") fetchLrc(m.title, m.artist || "").then(lrc => {   // letra chega async e atualiza em jogo
        if (!lrc) return;
        db.prepare("UPDATE songs SET lyrics=? WHERE id=?").run(lrc, songId);
        if (state.now && state.now.songId === songId) { state.now.lyrics = lrc; broadcast({ type: "lyrics", songId, lyrics: lrc }); }
      }).catch(() => {});
      break;
    }
    case "chat": {
      const text = String(m.text || "").slice(0, 300);
      if (!text) break;
      db.prepare("INSERT INTO msgs(name,text,ts) VALUES (?,?,?)").run(user.name, text, Date.now());
      broadcast({ type: "chat", name: user.name, text });
      break;
    }
    case "beSinger": {
      user.isSinger = !!m.on;
      broadcast({ type: "sys", text: user.isSinger ? `🎤 ${user.name} vai cantar no microfone do celular` : `${user.name} desligou o microfone` });
      break;
    }
    case "float": {                   // emoticon que sobe no telão
      const e = String(m.emoji || "").slice(0, 8);
      if (e) broadcast({ type: "float", emoji: e, name: user.name });
      break;
    }
    case "floatMsg": {                // balãozinho com msg curta subindo
      const t = String(m.text || "").slice(0, 60);
      if (t) broadcast({ type: "floatMsg", text: t, name: user.name });
      break;
    }
    case "needLrc": {                                 // letra perdida: busca sob demanda p/ mp4 baixado
      if (!state.now || state.now.songId !== m.songId) break;
      fetchLrc(String(m.title || ""), String(m.artist || "")).then(lrc => {
        if (!lrc) return;
        db.prepare("UPDATE songs SET lyrics=? WHERE id=?").run(lrc, m.songId);
        state.now.lyrics = lrc;
        broadcast({ type: "lyrics", songId: m.songId, lyrics: lrc });
      }).catch(() => {});
      break;
    }
    case "tglLrc": broadcast({ type: "tglLrc", by: user.name }); break;
    case "sysState": ws.send(JSON.stringify({ type: "sysState", on: !state.sysOff })); break;
    case "forceUpdate": if (user.isHost) { broadcast({ type: "reload" }); } break;
    case "toggleSys": {
      if (!user.isHost) break;
      state.sysOff = !state.sysOff;
      broadcast({ type: "sysState", on: !state.sysOff });
      broadcast({ type: "sys", text: state.sysOff ? "🎛️ sistema desativado pelo mestre" : "🎛️ sistema ativado!" });
      break;
    }
    case "resetScores": {
      if (!user.isHost) break;
      state.scores = { [TEAM_A]: 0, [TEAM_B]: 0 };
      state.individual = {}; state.partyScore = 0;
      saveParty();
      broadcast({ type: "sys", text: "🏆 placar zerado pelo mestre" });
      broadcast({ type: "room", state: roomState() });
      break;
    }
    case "wipeAll": {
      if (!user.isHost) break;
      const keep = ws;
      for (const [c, u] of [...state.users]) if (c !== keep) { try { c.close(4002, "wipe"); } catch {} }
      state.users = new Map([[keep, user]]);
      state.now = null; state.phase = "idle";
      state.rotation = []; state.teamOf = new Map(); state.skipVotes = new Set();
      state.scores = { [TEAM_A]: 0, [TEAM_B]: 0 };
      state.individual = {}; state.partyScore = 0; state.modeVotes = new Map();
      db.prepare("DELETE FROM songs; DELETE FROM votes; DELETE FROM msgs; DELETE FROM party;").run();
      db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('songs','votes','msgs')").run();
      for (const f of fs.readdirSync(MEDIA)) { try { fs.rmSync(path.join(MEDIA, f), { recursive: true }); } catch {} }
      saveParty();
      broadcast({ type: "room", state: roomState() });
      ws.send(JSON.stringify({ type: "sys", text: "🧹 festa zerada: fila, placar, jogadores e mídia" }));
      break;
    }
    case "sync": pushFull(ws, user); break;
    case "fx": {                                      // efeito sonoro: baixa e toca no telão
      const src = String(m.src || "");
      if (!/^https:\/\/(www\.)?myinstants\.com\/media\/sounds\/[^"&']+$/.test(src)) break;
      const file = path.join(FXDIR, cryptoHash(src) + ".mp3");
      const label = String(m.name || "").slice(0, 30);
      const play = () => broadcast({ type: "fx", src: `/fxcache/${path.basename(file)}`, by: user.name, name: label });
      if (fs.existsSync(file)) play();
      else fetch(src, { headers: { "User-Agent": "Mozilla/5.0" } })
        .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); })
        .then(b => { fs.writeFileSync(file, Buffer.from(b)); play(); })
        .catch(() => ws.send(JSON.stringify({ type: "err", text: "efeito indisponível" })));
      break;
    }
    case "clearQueue": {                              // limpa a fila de música
      db.prepare("DELETE FROM songs WHERE status='queued'").run();
      broadcast({ type: "sys", text: `${user.name} limpou a fila` });
      broadcast({ type: "room", state: roomState() });
      break;
    }
    case "progress": {                                // telão reporta onde está (p/ retomar depois)
      if (state.now && state.now.songId === m.songId) state.now.progress = m.t || 0;
      break;
    }
    case "playLast": {                              // host apertou "último da fila": toca a música mais recente (mesmo já tocada)
      if (!user.isHost) break;
      const last = db.prepare("SELECT * FROM songs ORDER BY id DESC LIMIT 1").get();
      if (!last) break;
      db.prepare("UPDATE songs SET status='queued' WHERE id=?").run(last.id);
      db.prepare("UPDATE songs SET id=(SELECT COALESCE(MIN(id),0)-1 FROM songs) WHERE id=?").run(last.id);
      if (state.now || state.phase === "voting") songEnd();     // corta o que estiver tocando
      else startNext();
      break;
    }
    case "playItem": {                              // host clicou ▶ numa música específica da fila
      if (!user.isHost) break;
      const it = db.prepare("SELECT * FROM songs WHERE status='queued' AND id=?").get(m.songId);
      if (!it) break;
      db.prepare("UPDATE songs SET id=(SELECT COALESCE(MIN(id),0)-1 FROM songs WHERE status='queued') WHERE id=?").run(m.songId);
      if (state.now || state.phase === "voting") songEnd();     // corta a atual e vai pra essa
      else startNext();
      break;
    }
    case "playNext": if (!user.isHost) break;
      if (state.now && state.phase !== "idle") { try { ws.send(JSON.stringify({ type: "playNow", now: state.now })); } catch (e) {} break; }  // retoma o vídeo atual
      if (!state.now) {                                       // nada tocando: primeira da fila; fila vazia -> pega do cache
        const nxt = db.prepare("SELECT * FROM songs WHERE status='queued' ORDER BY id LIMIT 1").get();
        if (nxt) { startNext(); break; }
        const cached = fs.readdirSync(MEDIA).filter(f => f.endsWith(".mp4"));
        if (cached.length) {
          const id = cached[0].replace(/\.mp4$/, "");
          const meta = db.prepare("SELECT title,artist FROM songs WHERE yt_id=? ORDER BY id DESC LIMIT 1").get(id) || { title: id, artist: "" };
          db.prepare(`INSERT INTO songs(title,artist,mode,yt_id,audio_url,artwork,duration,lyrics,added_by)
                      VALUES (?,?,?,?,?,?,?,?,?)`)
            .run(String(meta.title).slice(0, 120), String(meta.artist || "").slice(0, 80), "yt", id, "", "", 0, "", "karaokês do servidor");
          broadcast({ type: "songQueued", title: String(meta.title).slice(0, 60), by: "karaokês do servidor" });
        }
      }
      startNext();
      break;
    case "setSinger": if (user.isHost) { state.now.singer = (m.name || "").slice(0, 40); broadcast({ type: "now", now: state.now, phase: "singing" }); } break;
    case "beRotation": {                              // entrar/sair da fila de cantores
      const name = user.name;
      const i = state.rotation.indexOf(name);
      if (m.on && i < 0) { state.rotation.push(name); broadcast({ type: "sys", text: `🎤 ${name} entrou na fila dos cantores` }); }
      if (!m.on && i >= 0) { state.rotation.splice(i, 1); broadcast({ type: "sys", text: `${name} saiu da fila dos cantores` }); }
      saveParty(); broadcast({ type: "room", state: roomState() });
      break;
    }
    case "proposeMode": {                             // propor modo; outros aceitam via popup
      if (!["solo", "competitivo", "times"].includes(m.mode)) break;
      state.proposedMode = m.mode;
      state.modeVotes = new Map([[user.name, true]]);
      broadcast({ type: "proposal", mode: m.mode, by: user.name });
      broadcast({ type: "sys", text: `🎮 ${user.name} propôs modo ${m.mode.toUpperCase()} — aceitem na tela de vocês!` });
      break;
    }
    case "modeVote": {                                // { accept: true|false }
      if (!state.modeVotes.size || state.modeVotes.has(user.name)) break;
      state.modeVotes.set(user.name, !!m.accept);
      const proposer = state.modeVotes.keys().next().value;
      const others = [...state.users.values()].filter(u => !u.isHost && u.name !== proposer);
      const accepted = others.filter(u => state.modeVotes.get(u.name) === true).length;
      const refused = others.some(u => state.modeVotes.get(u.name) === false);
      if (refused) {
        state.modeVotes = new Map(); state.proposedMode = null;
        broadcast({ type: "proposal", mode: null });
        broadcast({ type: "sys", text: `❌ proposta de modo recusada` });
      } else if (accepted >= Math.ceil(others.length / 2)) {   // maioria: abas abertas sem votar não travam
        state.gameMode = state.proposedMode;
        state.modeVotes = new Map(); state.proposedMode = null;
        saveParty();
        broadcast({ type: "gameMode", mode: state.gameMode });
        broadcast({ type: "sys", text: `🎮 modo de jogo agora: ${state.gameMode.toUpperCase()}` });
      } else {
        broadcast({ type: "sys", text: `⏳ proposta: ${accepted}/${Math.ceil(others.length / 2)} aceitaram` });
      }
      broadcast({ type: "room", state: roomState() });
      break;
    }
    case "pickTeam": {
      const t = m.team === "a" ? TEAM_A : m.team === "b" ? TEAM_B : null;
      if (t) { state.teamOf.set(user.name, t); saveParty(); broadcast({ type: "sys", text: `${user.name} entrou pro time ${t}` }); ws.send(JSON.stringify({ type: "yourTeam", team: t })); }
      break;
    }
    case "skip":     if (user.isHost) finishSong(); break;
    case "playNow": {
      const id = m.id | 0;
      const sng = db.prepare("SELECT id FROM songs WHERE id=? AND status='queued'").get(id);
      if (sng) {
        db.prepare("UPDATE songs SET id = (SELECT COALESCE(MIN(id),0) - 1 FROM songs) WHERE id=?").run(id);
        broadcast({ type: "sys", text: `${user.name} trocou a ordem: "${(db.prepare("SELECT title FROM songs WHERE id=?").get(id) || {}).title || ""}" toca agora` });
        if (state.phase === "idle" || !state.now) startNext(); else finishSong();
      }
      break;
    }
    case "skipVote": {                               // convidados votam para pular
      if (state.phase !== "singing") break;
      state.skipVotes = state.skipVotes || new Set();
      state.skipVotes.add(user.name);
      var guests = [...state.users.values()].filter(u => !u.isHost).length;
      var needed = Math.max(1, Math.ceil(guests / 2));
      broadcast({ type: "sys", text: `${user.name} quer pular (${state.skipVotes.size}/${needed})` });
      if (state.skipVotes.size >= needed) { state.skipVotes = new Set(); finishSong(); }
      break;
    }
    case "ping":   ws.send(JSON.stringify({ type: "pong", t: m.t })); break;
    case "songEnd":  songEnd(); break;            // player avisou que a música acabou
    case "votingDone": if (user.isHost) closeVoting(); break;
    case "vote": {
      if (state.phase !== "voting" || !state.now) break;
      const v = Math.max(1, Math.min(5, m.value | 0));
      db.prepare("INSERT OR REPLACE INTO votes(song_id,user_id,value) VALUES (?,?,?)").run(state.now.songId, user.id, v);
      const t = db.prepare("SELECT COALESCE(SUM(value),0) s, COUNT(*) n FROM votes WHERE song_id=?").get(state.now.songId);
      broadcast({ type: "votes", sum: t.s, count: t.n });
      break;
    }
  }
}

async function startNext() {
  if (state.busy) return;
  state.busy = true;
  try {
    const song = db.prepare("SELECT * FROM songs WHERE status='queued' ORDER BY id LIMIT 1").get();
    if (!song) { state.now = null; state.phase = "idle"; return; }
    const singer = nextOnlineSinger();
    let mode = song.mode, yt_id = song.yt_id, media_url = "";
    const cached = song.mode === "yt" && song.yt_id && fs.existsSync(path.join(MEDIA, song.yt_id + ".mp4"));
    const secs = cached ? 2 : 8;         // pronto em disco: 2s; precisa baixar: 8s de aviso antes de puxar
    broadcast({ type: "countdown", secs, singer });
    await new Promise(r => setTimeout(r, secs * 1000));
    if (song.mode === "yt" && song.yt_id) {
      if (!cached) broadcast({ type: "sys", text: "⬇️ baixando música pro telão…" });
      const file = cached ? path.join(MEDIA, song.yt_id + ".mp4") : await downloadYt(song.yt_id);
      if (file) { mode = "media"; media_url = `/media/${song.yt_id}.mp4`; }
      else broadcast({ type: "sys", text: "⚠️ download falhou, usando player do YouTube" });
      pruneMedia();
    }
    state.now = {
      songId: song.id, title: song.title, artist: song.artist,
      mode, yt_id, audio_url: song.audio_url, media_url,
      artwork: song.artwork, duration: song.duration, lyrics: song.lyrics,
      singer: singer || "", addedBy: song.added_by,
    };
    state.phase = "singing";
    db.prepare("UPDATE songs SET status='done' WHERE id=?").run(song.id);
    broadcast({ type: "now", now: state.now, phase: "singing" });
  } finally { state.busy = false; }
  broadcast({ type: "room", state: roomState() });
}
function songEnd() {                 // fim da música -> 30s de votação -> próxima
  state.skipVotes = new Set();
  if (state.phase !== "singing" || !state.now) return;
  state.phase = "voting";
  broadcast({ type: "phase", phase: "voting", secs: 15 });
  broadcast({ type: "room", state: roomState() });
  clearTimeout(state.voteTimer);
  state.voteTimer = setTimeout(closeVoting, 15_000);
}
function closeVoting() {
  if (state.phase !== "voting") return;
  clearTimeout(state.voteTimer);
  finishSong();
  startNext();
}
function finishSong() {
  if (!state.now) return;
  const t = db.prepare("SELECT COALESCE(SUM(value),0) s, COUNT(*) n FROM votes WHERE song_id=?").get(state.now.songId);
  const team = state.teamOf.get(state.now.singer);
  if (state.gameMode === "solo" && t.n) {
    state.individual[state.now.singer] = (state.individual[state.now.singer] || 0) + t.s;
    saveParty();
  } else if (state.gameMode === "times" && t.n) { state.partyScore += t.s; saveParty(); }
  else if (state.gameMode === "competitivo" && team && t.n) { state.scores[team] += t.s; saveParty(); }
  broadcast({ type: "result", title: state.now.title, sum: t.s, count: t.n, team, teamTotal: team ? state.scores[team] : null,
    solo: state.now.singer, soloTotal: state.gameMode === "solo" ? state.individual[state.now.singer] : null,
    partyTotal: state.gameMode === "times" ? state.partyScore : null });
  state.now = null; state.phase = "idle";
  broadcast({ type: "room", state: roomState() });
}

function micFrame(data, user) {
  if (!state.now || state.now.singer !== user.name) return;   // só transmite se for a vez de quem canta
  for (const [ws, u] of state.users) if (u.isHost) ws.send(data, { binary: true });
}
setInterval(() => {                       // sem telão na sala, música não pode ficar presa
  if (state.phase === "singing" && ![...state.users.values()].some(u => u.isHost)) songEnd();
}, 5000);
setInterval(pruneMedia, 60_000);          // disco só com a atual e a próxima

function prefetchFx() {                            // baixa antes os efeitos de Faro e Ratinho + música de espera
  ["rodrigo faro", "ratinho"].forEach(term => {
    fetch(`https://www.myinstants.com/pt/search/?name=${encodeURIComponent(term)}`, { headers: { "User-Agent": "Mozilla/5.0" } })
      .then(r => r.text()).then(page => {
        const re = /play\('([^']+\.mp3)',\s*'([^']*)'/g;
        let m, n = 0;
        while ((m = re.exec(page)) && n < 6) {
          const file = path.join(FXDIR, cryptoHash(m[1]) + ".mp3");
          if (fs.existsSync(file)) { n++; continue; }
          fetch(new URL(m[1], "https://www.myinstants.com").href, { headers: { "User-Agent": "Mozilla/5.0" } })
            .then(r => r.ok ? r.arrayBuffer() : Promise.reject())
            .then(b => fs.writeFileSync(file, Buffer.from(b)))
            .catch(() => {});
          n++;
        }
      }).catch(() => {});
  });
}
prefetchFx();
(function seedTopKaraoke() {                       // pré-carrega os 10 karaokes mais cantados do BR
  const TOP = [
    ["Evidências", "Chitãozinho & Xororó", "ePjtnSPFWK8"],
    ["Garota de Ipanema", "Tom Jobim & Vinícius de Moraes", "MGpAaS9byJs"],
    ["Que Sera", "Djavan", "SSJH9EF1j-c"],
    ["Trem-Bala", "Ana Vilela", "MA9UIZfUmLE"],
    ["Deixe Acontecer", "Grupo Revelação", "Q7XXUXOQzO4"],
    ["Escudo Anti-Sadness", "Dilsinho", "hR4XvYpO8aM"],
    ["Ovelha Negra", "Rita Lee", "D7oVY3vnv-A"],
    ["Sina", "Djavan", "NQEg8eH3yFE"],
    ["Eu Sei de Cor", "MC Maneirinho", "TnUlTa4Jx-Y"],
    ["Batom de Cereja", "Israel & Rodolffo", "fS1xJpAUbgY"],
  ];
  let done = 0;
  const next = () => {
    if (done >= TOP.length) return;
    const [title, artist, id] = TOP[done++];
    if (fs.existsSync(path.join(MEDIA, id + ".mp4"))) return next();
    downloadYt(id).then(() => { pruneMedia(); setTimeout(next, 4000); });
  };
  setTimeout(next, 5000);
})();

server.listen(PORT, () => {
  const addr = lanAddr();
  console.log(`🦀 Kantada da Galera — porta ${PORT}`);
  console.log(`   Telão:    http://${addr}:${PORT}/`);
  console.log(`   Celulares: http://${addr}:${PORT}/m  (QR em /qr)`);
  if (!YT_API_KEY) console.log("   [i] sem YOUTUBE_API_KEY: busca usa previews de música + link do YouTube colado");
});
