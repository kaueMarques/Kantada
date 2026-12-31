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
const BEACH_VIDEO_ID = "cB_CwY9dhrA";
const ENABLE_BEACH_VIDEO_AUTOPLAY = process.env.ENABLE_BEACH_VIDEO_AUTOPLAY === "true";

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
try { db.exec("ALTER TABLE songs ADD COLUMN media TEXT DEFAULT ''"); } catch {}
if (!ENABLE_BEACH_VIDEO_AUTOPLAY) {
  db.prepare("DELETE FROM songs WHERE status='queued' AND yt_id=? AND added_by=?")
    .run(BEACH_VIDEO_ID, "karaokês do servidor");
}

const TEAM_A = "Golfinhos 🐬", TEAM_B = "Caranguejos 🦀";
const kv = {
  get(k, d) { const r = db.prepare("SELECT v FROM party WHERE k=?").get(k); return r ? JSON.parse(r.v) : d; },
  set(k, v) { db.prepare("INSERT OR REPLACE INTO party(k,v) VALUES (?,?)").run(k, JSON.stringify(v)); },
};
const state = {
  phase: "idle", now: null, users: new Map(),
  rotation: kv.get("rotation", []),                       
  teamOf: new Map(kv.get("teamOf", [])),                  
  scores: { [TEAM_A]: kv.get(TEAM_A, 0), [TEAM_B]: kv.get(TEAM_B, 0) },
  gameMode: kv.get("gameMode", "solo"),                   
  individual: kv.get("individual", {}),                   
  partyScore: kv.get("partyScore", 0),                    
  modeVotes: new Map(),                                   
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
    features: { beachVideoAutoplay: ENABLE_BEACH_VIDEO_AUTOPLAY },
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
  if (link) {                                     
    const id = link[1];
    return ytSearch(`https://www.youtube.com/watch?v=${id}`)
      .then(l => {
        const hit = l.filter(x => x.id === `yt:${id}`);
        return hit.length ? hit : [{ id: `yt:${id}`, title: "Vídeo do YouTube", artist: "YouTube" }];
      });
  }
  return ytSearch(q);                     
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
async function resolveTrack(q) {   
  if (!q.startsWith("yt:")) throw new Error("só vídeo do YouTube é aceito");
  const yt_id = q.slice(3);
  return { mode: "yt", yt_id };
}

const DIST = path.join(__dirname, "dist");
const MEDIA = path.join(__dirname, "media");
const FXDIR = path.join(MEDIA, "fx");
fs.mkdirSync(FXDIR, { recursive: true });
const downloading = new Set();
const DL_CAP = 10;                       
const MEDIA_MAX = 5 * 1024 ** 3;         
const MEDIA_SOFT = 4.5 * 1024 ** 3;      
const HLSDIR = path.join(MEDIA, "hls");
const hlsQueue = [];
const hlsScheduled = new Set();
let hlsBusy = false;

function hlsIsReady(ytId) {
  const pl = path.join(HLSDIR, ytId, "index.m3u8");
  return fs.existsSync(pl) && fs.readFileSync(pl, "utf8").includes("#EXT-X-ENDLIST");
}
function hlsPrepare(ytId, file) {
  return new Promise(resolve => {
    const dir = path.join(HLSDIR, ytId);
    const pl = path.join(dir, "index.m3u8");
    if (hlsIsReady(ytId)) return resolve(true);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const ff = require("child_process").spawn("ffmpeg", [
      "-i", file, "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "baseline", "-level", "3.1",
      "-vf", "scale=-2:720", "-maxrate", "900k", "-bufsize", "1200k", "-g", "48", "-keyint_min", "48",
      "-c:a", "aac", "-b:a", "96k", "-hls_time", "4", "-hls_list_size", "0", "-hls_segment_type", "mpegts",
      "-movflags", "+faststart", pl,
    ], { stdio: ["ignore", "ignore", "ignore"] });
    ff.on("close", c => resolve(c === 0));
    ff.on("error", () => resolve(false));
  });
}
function prepareHlsAhead(ytId, file) {
  if (!file || hlsScheduled.has(ytId)) return;
  if (hlsIsReady(ytId)) return;
  hlsScheduled.add(ytId);
  hlsQueue.push({ ytId, file });
  runHlsQueue();
}
function runHlsQueue() {
  if (hlsBusy || !hlsQueue.length) return;
  hlsBusy = true;
  const job = hlsQueue.shift();
  hlsPrepare(job.ytId, job.file).then(ok => {
    if (!ok) console.error(`falha ao preparar HLS para ${job.ytId}`);
  }).catch(err => {
    console.error(`falha ao preparar HLS para ${job.ytId}:`, err);
  }).then(() => {
    hlsScheduled.delete(job.ytId);
    hlsBusy = false;
    runHlsQueue();
  });
}
function pruneMedia() {                            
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
setInterval(() => {                                
  for (const id of queueIds(DL_CAP)) {
    if (downloading.has(id)) continue;
    const file = path.join(MEDIA, id + ".mp4");
    if (fs.existsSync(file)) {
      prepareHlsAhead(id, file);
    } else if (state.phase !== "singing" && state.phase !== "voting" && !downloading.has(id)) {
      downloadYt(id).then(file => {
        if (file) prepareHlsAhead(id, file);
        pruneMedia();
      });
      break;
    }
  }
}, 8000);
function downloadYt(ytId) {                       
  const out = path.join(MEDIA, `${ytId}.mp4`);
  if (downloading.has(ytId)) return new Promise(res => {
    const t = setInterval(() => {
      if (!downloading.has(ytId)) finish(fs.existsSync(out) ? out : null);
    }, 1000);
    const timeout = setTimeout(() => finish(null), 120_000);
    function finish(file) { clearInterval(t); clearTimeout(timeout); res(file); }
  });
  if (fs.existsSync(out)) return Promise.resolve(out);
  downloading.add(ytId);
  return new Promise(res => {
    let lastPct = -1, buf = "";
    const p = require("child_process").spawn("yt-dlp", [
      "-f", "bv*[height<=720][vcodec^=avc1][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4][vcodec^=avc1]/bv*[height<=720][vcodec^=avc1]+ba/b[height<=720][vcodec^=avc1]/bv*[height<=720]+ba/b",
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
      if (code !== 0) { downloading.delete(ytId); broadcast({ type: "dlProgress", ytId, pct: -1 }); return res(null); }
      db.prepare("UPDATE songs SET media=? WHERE yt_id=?").run("/media/" + ytId + ".mp4", ytId);
      const tmp = path.join(MEDIA, `__fs_${ytId}.mp4`);
      const fx = require("child_process").spawn("ffmpeg", ["-y", "-i", out, "-c", "copy", "-movflags", "+faststart", tmp], { stdio: ["ignore", "ignore", "ignore"] });
      fx.on("close", fc => {
        if (fc === 0) { try { fs.renameSync(tmp, out); } catch (e) {} }
        else { try { fs.unlinkSync(tmp); } catch (e) {} }
        downloading.delete(ytId);
        broadcast({ type: "dlProgress", ytId, pct: 100 });
        res(out);
      });
      fx.on("error", () => { downloading.delete(ytId); broadcast({ type: "dlProgress", ytId, pct: 100 }); res(out); });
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
    if (url.pathname.startsWith("/hls/")) {
      const parts = url.pathname.slice(5).split("/");
      const dirOk = /^[\w-]{1,24}$/.test(parts[0] || "");
      const fileOk = parts[1] && /^[\w.-]+(\.m3u8|\.ts)$/.test(parts[1]);
      if (!dirOk || !fileOk) { res.writeHead(404); return res.end(); }
      const file = path.join(HLSDIR, parts[0], parts[1]);
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      const ext = path.extname(file);
      res.writeHead(200, { "Content-Type": ext === ".m3u8" ? "application/vnd.apple.mpegurl" : "video/mp2t", "Cache-Control": "no-store" });
      return fs.createReadStream(file).pipe(res);
    }
    if (url.pathname.startsWith("/media/")) {          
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
    if (url.pathname === "/fx") {                      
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
    if (url.pathname.startsWith("/fxcache/")) {        
      const file = path.join(FXDIR, path.basename(url.pathname));
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=31536000" });
      fs.createReadStream(file).pipe(res);
      return;
    }
    if (url.pathname === "/search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return res.end("[]");
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(await searchMusic(q)));
    }
  let file = url.pathname === "/" ? "host.html" : url.pathname.replace(/^\//, "").replace(/^m$/, "index.html");
  if (file.includes("..")) { res.writeHead(400); return res.end(); }
  const abs = path.join(DIST, file);
  if (!fs.existsSync(abs)) { res.writeHead(503); return res.end("rode `npm run build` primeiro"); }
    const buf = fs.readFileSync(abs);
    const hashed = /\/assets\//.test(abs);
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

  const user = { id: nextUserId++, name: "", isHost: false, isSinger: false };
  state.users.set(ws, user);
  ws.on("message", (data, isBinary) => {
    if (isBinary) return;                          
    let m; try { m = JSON.parse(data); } catch { return; }
    user.chain = (user.chain || Promise.resolve())          
      .then(() => handle(m, ws, user))
      .catch(e => { try { ws.send(JSON.stringify({ type: "err", text: e.message })); } catch {} });
  });
  ws.on("close", () => { state.users.delete(ws); broadcast({ type: "room", state: roomState() }); });
});

async function handle(m, ws, user) {
  switch (m.type) {
    case "hello": {
      user.isHost = m.role === "host";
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
      const known = db.prepare("SELECT id,media FROM songs WHERE yt_id=? ORDER BY id DESC LIMIT 1").get(yt_id);
      const songId = known ? known.id : db.prepare(`INSERT INTO songs(title,artist,mode,yt_id,lyrics,added_by)
        VALUES (?,?,?,?,?,?)`).run(String(m.title || "").slice(0, 120), String(m.artist || "").slice(0, 80),
        "yt", yt_id, await fetchLrc(String(m.title || ""), String(m.artist || "")), user.name).lastInsertRowid;
      const media = (known && known.media) || "/media/" + yt_id + ".mp4";
      if (!known || !known.media) db.prepare("UPDATE songs SET media=? WHERE yt_id=?").run(media, yt_id);
      prepareHlsAhead(yt_id, path.join(MEDIA, yt_id + ".mp4"));
      broadcast({ type: "sys", text: `${user.name} puxou do cache: ${m.title || yt_id}` });
      if (state.phase === "idle" || !state.now) {
        db.prepare("UPDATE songs SET status='done' WHERE id=?").run(songId);
        state.now = { songId, title: m.title || yt_id, artist: m.artist || "", mode: "media", yt_id,
          audio_url: "", media_url: media, artwork: "", duration: 0,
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
      if (meta.mode === "yt" && meta.yt_id) downloadYt(meta.yt_id).then(file => {
        if (file) prepareHlsAhead(meta.yt_id, file);
        pruneMedia();
      });
      broadcast({ type: "songQueued", title: String(m.title || "").slice(0, 60), by: user.name });
      broadcast({ type: "room", state: roomState() });
      if (!state.now && state.phase !== "singing") startNext();   
      if (meta.lyrics === "") fetchLrc(m.title, m.artist || "").then(lrc => {   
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
    case "float": {                   
      const e = String(m.emoji || "").slice(0, 8);
      if (e) broadcast({ type: "float", emoji: e, name: user.name });
      break;
    }
    case "floatMsg": {                
      const t = String(m.text || "").slice(0, 60);
      if (t) broadcast({ type: "floatMsg", text: t, name: user.name });
      break;
    }
    case "needLrc": {                                 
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
    case "fx": {                                      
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
    case "clearQueue": {                              
      db.prepare("DELETE FROM songs WHERE status='queued'").run();
      broadcast({ type: "sys", text: `${user.name} limpou a fila` });
      broadcast({ type: "room", state: roomState() });
      break;
    }
    case "progress": {                                
      if (state.now && state.now.songId === m.songId) state.now.progress = m.t || 0;
      break;
    }
    case "playLast": {
      if (!user.isHost) break;
      const last = db.prepare("SELECT * FROM songs ORDER BY id DESC LIMIT 1").get();
      if (!last) break;
      db.prepare("UPDATE songs SET status='queued' WHERE id=?").run(last.id);
      db.prepare("UPDATE songs SET id=(SELECT COALESCE(MIN(id),0)-1 FROM songs) WHERE id=?").run(last.id);
      if (last.mode === "yt" && last.yt_id) downloadYt(last.yt_id).then(file => {
        if (file) prepareHlsAhead(last.yt_id, file);
      });
      if (state.now || state.phase === "voting") songEnd();     
      else startNext();
      break;
    }
    case "playItem": {                              
      if (!user.isHost) break;
      const it = db.prepare("SELECT * FROM songs WHERE status='queued' AND id=?").get(m.songId);
      if (!it) break;
      db.prepare("UPDATE songs SET id=(SELECT COALESCE(MIN(id),0)-1 FROM songs WHERE status='queued') WHERE id=?").run(m.songId);
      if (it.mode === "yt" && it.yt_id) downloadYt(it.yt_id).then(file => {
        if (file) prepareHlsAhead(it.yt_id, file);
      });
      if (state.now || state.phase === "voting") songEnd();     
      else startNext();
      break;
    }
    case "playNext": if (!user.isHost) break;
      if (state.now && state.phase !== "idle") { try { ws.send(JSON.stringify({ type: "playNow", now: state.now })); } catch (e) {} break; }  
      if (!state.now) {                                       
        const nxt = db.prepare("SELECT * FROM songs WHERE status='queued' ORDER BY id LIMIT 1").get();
        if (nxt) { startNext(); break; }
        const cached = fs.readdirSync(MEDIA).filter(f => f.endsWith(".mp4")
          && (ENABLE_BEACH_VIDEO_AUTOPLAY || f !== BEACH_VIDEO_ID + ".mp4"));
        if (cached.length) {
          const id = cached[0].replace(/\.mp4$/, "");
          const meta = db.prepare("SELECT title,artist FROM songs WHERE yt_id=? ORDER BY id DESC LIMIT 1").get(id) || { title: id, artist: "" };
          db.prepare(`INSERT INTO songs(title,artist,mode,yt_id,audio_url,artwork,duration,lyrics,added_by)
                      VALUES (?,?,?,?,?,?,?,?,?)`)
            .run(String(meta.title).slice(0, 120), String(meta.artist || "").slice(0, 80), "yt", id, "", "", 0, "", "karaokês do servidor");
          prepareHlsAhead(id, path.join(MEDIA, id + ".mp4"));
          broadcast({ type: "songQueued", title: String(meta.title).slice(0, 60), by: "karaokês do servidor" });
        }
      }
      startNext();
      break;
    case "setSinger": if (user.isHost) { state.now.singer = (m.name || "").slice(0, 40); broadcast({ type: "now", now: state.now, phase: "singing" }); } break;
    case "beRotation": {                              
      const name = user.name;
      const i = state.rotation.indexOf(name);
      if (m.on && i < 0) { state.rotation.push(name); broadcast({ type: "sys", text: `🎤 ${name} entrou na fila dos cantores` }); }
      if (!m.on && i >= 0) { state.rotation.splice(i, 1); broadcast({ type: "sys", text: `${name} saiu da fila dos cantores` }); }
      saveParty(); broadcast({ type: "room", state: roomState() });
      break;
    }
    case "proposeMode": {                             
      if (!["solo", "competitivo", "times"].includes(m.mode)) break;
      state.proposedMode = m.mode;
      state.modeVotes = new Map([[user.name, true]]);
      broadcast({ type: "proposal", mode: m.mode, by: user.name });
      broadcast({ type: "sys", text: `🎮 ${user.name} propôs modo ${m.mode.toUpperCase()} — aceitem na tela de vocês!` });
      break;
    }
    case "modeVote": {                                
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
      } else if (accepted >= Math.ceil(others.length / 2)) {   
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
    case "skipVote": {                               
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
    case "songEnd":  songEnd(); break;            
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
  if (state.busy || state.now || state.phase !== "idle") return;
  state.busy = true;
  try {
    const song = db.prepare("SELECT * FROM songs WHERE status='queued' ORDER BY id LIMIT 1").get();
    if (!song) { state.now = null; state.phase = "idle"; return; }
    const singer = nextOnlineSinger();
    let mode = song.mode, yt_id = song.yt_id, media_url = "";
    const cached = song.mode === "yt" && song.yt_id && fs.existsSync(path.join(MEDIA, song.yt_id + ".mp4"))
      && !downloading.has(song.yt_id);
    const secs = cached ? 2 : 8;         
    broadcast({ type: "countdown", secs, singer });
    await new Promise(r => setTimeout(r, secs * 1000));
    if (song.mode === "yt" && song.yt_id) {
      if (!cached) broadcast({ type: "sys", text: "⬇️ baixando música pro telão…" });
      let file = cached ? path.join(MEDIA, song.yt_id + ".mp4") : await downloadYt(song.yt_id);
      if (!file) {                                     
        broadcast({ type: "sys", text: "⏳ download ainda não terminou — aguardando…" });
        const t0 = Date.now();
        while (!file && Date.now() - t0 < 90_000) {
          await new Promise(r => setTimeout(r, 5000));
          file = fs.existsSync(path.join(MEDIA, song.yt_id + ".mp4")) ? path.join(MEDIA, song.yt_id + ".mp4")
                                                                      : await downloadYt(song.yt_id);
        }
      }
      if (file) {
        mode = "media";
        prepareHlsAhead(yt_id, file);
        media_url = song.media || `/media/${song.yt_id}.mp4`;
        if (!song.media) db.prepare("UPDATE songs SET media=? WHERE yt_id=?").run(media_url, song.yt_id);
      }
      else {                                            
        db.prepare("UPDATE songs SET status='error' WHERE id=?").run(song.id);
        broadcast({ type: "sys", text: "⚠️ não consegui baixar essa — pulando pra próxima" });
        pruneMedia();
        state.now = null; state.phase = "idle";
        setTimeout(startNext, 200);                     
        return;
      }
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
    if (!song.lyrics) fetchLrc(song.title, song.artist).then(lrc => {     
      if (!lrc) return;
      db.prepare("UPDATE songs SET lyrics=? WHERE id=?").run(lrc, song.id);
      if (state.now && state.now.songId === song.id) {
        state.now.lyrics = lrc;
        broadcast({ type: "lyrics", songId: song.id, lyrics: lrc });
      }
    }).catch(() => {});
  } finally { state.busy = false; }
  broadcast({ type: "room", state: roomState() });
}
function songEnd() {                 
  state.skipVotes = new Set();
  if (state.phase !== "singing" || !state.now) return;
  const temFila = !!db.prepare("SELECT id FROM songs WHERE status='queued' LIMIT 1").get();
  if (temFila) {
    finishSong();
    startNext();                     
    return;
  }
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
  if (!state.now || state.now.singer !== user.name) return;   
  for (const [ws, u] of state.users) if (u.isHost) ws.send(data, { binary: true });
}
setInterval(() => {                       
  if (state.phase === "singing" && ![...state.users.values()].some(u => u.isHost)) songEnd();
}, 5000);
setInterval(pruneMedia, 60_000);          

function prefetchFx() {                            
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
(function seedTopKaraoke() {                       
  const TOP = [
    ["Andar Com Fé", "Gilberto Gil", "PuUVslugZTs"],
    ["Palco", "Gilberto Gil", "Y8WJFqw9ObI"],
    ["Tudo Mais", "Gilberto Gil", "0dgiO23DGCI"],
    ["Refazenda", "Gilberto Gil", "m5Lh-ezbSIM"],
    ["Amor Azul", "Djavan", "D7vsEyM_5UM"],
    ["Capim", "Djavan", "hp2-JuIDndQ"],
    ["Flor de Lis", "Djavan", "CWNiLnjJbt0"],
    ["Pétala", "Djavan", "Kb0N2ts4_R4"],
    ["Garota de Ipanema", "Tom Jobim & Vinícius de Moraes", "MGpAaS9byJs"],
    ["Ovelha Negra", "Rita Lee", "D7oVY3vnv-A"],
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
