// 星聊服务器版 — Cloudflare Worker（原创代码 © song / 福音传递爱 · 星语）
// 后端 API + 内嵌前端单页。全部数据存 D1（免费方案，不用 R2）：
// 媒体切成 ≤900KB 分片存 media_chunks 表，播放按片拼接流式返回支持 Range。
// 不复制微信/信仰等第三方素材与代码。

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization,Range",
  "Access-Control-Expose-Headers": "Content-Range,Content-Length,Accept-Ranges",
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({}, JSON_HEADERS, CORS),
  });
}
function err(message, status) { return json({ ok: false, error: message }, status || 400); }
function now() { return Date.now(); }
function levelOf(xp) { return Math.floor(Math.sqrt((xp || 0) / 100)) + 1; }

function bufToHex(buf) {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function hexToBuf(hex) {
  const a = new Uint8Array(hex.length / 2);
  for (let i = 0; i < a.length; i++) a[i] = parseInt(hex.substr(i * 2, 2), 16);
  return a;
}
function randHex(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return bufToHex(a.buffer);
}
function randCode(len) {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  return Array.from(a).map((b) => chars[b % chars.length]).join("");
}

// PBKDF2 密码哈希（不存明文）
async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: hexToBuf(saltHex), iterations: 100000, hash: "SHA-256" },
    key, 256
  );
  return bufToHex(bits);
}
function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function currentUser(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?"
  ).bind(token, now()).first();
  return row || null;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, name: u.name, xingyu_no: u.xingyu_no,
    avatar_url: u.avatar_key ? "/media/" + u.avatar_key : null,
    bio: u.bio || "", bubble: u.bubble || "star",
    cover_url: u.cover_key ? "/media/" + u.cover_key : null, cover_type: u.cover_type || null,
    gender: u.gender || "", birthday: u.birthday || "", city: u.city || "", region: u.region || "",
    vehicle: u.vehicle || "", title: u.title || "",
    name_style: u.name_style || "rainbow",
    xp: u.xp || 0, level: levelOf(u.xp || 0),
    created_at: u.created_at,
  };
}

async function addXp(env, userId, amount) {
  await env.DB.prepare("UPDATE users SET xp = xp + ? WHERE id = ?").bind(amount, userId).run();
}

async function readJson(request) {
  try { return await request.json(); } catch (e) { return {}; }
}

function cleanName(s, fallback) {
  const v = String(s || "").trim().slice(0, 30);
  return v || fallback;
}


// ---------- 自动建表/补字段（兼容旧库） ----------
let schemaReady=false;
async function ensureSchema(env){
  if(schemaReady)return;
  const cols=[["users","cover_key TEXT"],["users","cover_type TEXT"],["users","gender TEXT"],["users","birthday TEXT"],
  ["users","city TEXT"],["users","region TEXT"],["users","vehicle TEXT"],["users","title TEXT"],
  ["rooms","kind TEXT DEFAULT 'group'"],["rooms","dm_key TEXT"],
  ["messages","color TEXT"],["posts","color TEXT"],["posts","voice_key TEXT"],
  ["post_comments","media_key TEXT"],["post_comments","media_type TEXT"],["post_comments","color TEXT"],["post_comments","voice_key TEXT"]];
  for(const [t,c] of cols){try{await env.DB.prepare("ALTER TABLE "+t+" ADD COLUMN "+c).run();}catch(e){}}
  const tables=[
  "CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL, caller_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'video', status TEXT NOT NULL DEFAULT 'ringing', offer TEXT, answer TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS call_ice (id INTEGER PRIMARY KEY AUTOINCREMENT, call_id INTEGER NOT NULL, user_id INTEGER NOT NULL, candidate TEXT NOT NULL, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS videos (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT '短视频', media_key TEXT, media_mime TEXT, source TEXT NOT NULL DEFAULT 'upload', external_id TEXT UNIQUE, embed_url TEXT, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS video_likes (video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(video_id,user_id))",
  "CREATE TABLE IF NOT EXISTS video_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)"];
  for(const t of tables){try{await env.DB.prepare(t).run();}catch(e){}}
  schemaReady=true;
}
function zodiac(b){if(!b)return "";const m=parseInt(b.slice(5,7),10),d=parseInt(b.slice(8,10),10);if(!m||!d)return "";
 const z=[["摩羯座",19],["水瓶座",18],["双鱼座",20],["白羊座",19],["金牛座",20],["双子座",21],["巨蟹座",22],["狮子座",22],["处女座",22],["天秤座",23],["天蝎座",22],["射手座",21],["摩羯座",31]];
 return d<z[m-1][1]?z[m-1][0]:z[m][0];}
function ageOf(b){if(!b)return null;const t=new Date(),y=parseInt(b.slice(0,4),10),m=parseInt(b.slice(5,7),10),d=parseInt(b.slice(8,10),10);
 let a=t.getFullYear()-y;if(t.getMonth()+1<m||(t.getMonth()+1===m&&t.getDate()<d))a--;return a>=0?a:null;}

// ---------- 账号 ----------
async function handleRegister(request, env) {
  const body = await readJson(request);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const name = cleanName(body.name, email.split("@")[0] || "星语家人");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("邮箱格式不正确");
  if (password.length < 6) return err("密码至少 6 位");
  const exists = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (exists) return err("这个邮箱已经注册过了，请直接登录", 409);
  const salt = randHex(16);
  const hash = await hashPassword(password, salt);
  let xingyuNo = "XL" + (10001 + Math.floor(Math.random() * 89999));
  for (let i = 0; i < 5; i++) {
    const dup = await env.DB.prepare("SELECT id FROM users WHERE xingyu_no = ?").bind(xingyuNo).first();
    if (!dup) break;
    xingyuNo = "XL" + (10001 + Math.floor(Math.random() * 89999));
  }
  const res = await env.DB.prepare(
    "INSERT INTO users (email, pass_hash, salt, name, xingyu_no, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(email, hash, salt, name, xingyuNo, now()).run();
  const userId = res.meta.last_row_id;
  const token = randHex(32);
  await env.DB.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(token, userId, now() + 30 * 24 * 3600 * 1000).run();
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first();
  return json({ ok: true, token: token, user: publicUser(user) });
}

async function handleLogin(request, env) {
  const body = await readJson(request);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
  if (!user) return err("账号不存在，请先注册", 404);
  const hash = await hashPassword(password, user.salt);
  if (!safeEqual(hash, user.pass_hash)) return err("密码不正确", 401);
  const token = randHex(32);
  await env.DB.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(token, user.id, now() + 30 * 24 * 3600 * 1000).run();
  return json({ ok: true, token: token, user: publicUser(user) });
}

async function handleProfile(request, env, user) {
  const body = await readJson(request);
  const name = cleanName(body.name, user.name);
  const bio = body.bio!==undefined ? String(body.bio||"").slice(0,120) : (user.bio||"");
  const bubble = String(body.bubble || user.bubble || "star").slice(0, 30);
  const nameStyle = String(body.name_style || user.name_style || "rainbow").slice(0, 30);
  const avatarKey = body.avatar_key ? String(body.avatar_key).slice(0, 300) : user.avatar_key;
  const coverKey = body.cover_key ? String(body.cover_key).slice(0,300) : user.cover_key;
  const coverType = body.cover_type ? String(body.cover_type).slice(0,20) : user.cover_type;
  const f=(k,max)=>body[k]!==undefined?String(body[k]||"").slice(0,max):(user[k]||"");
  await env.DB.prepare(
    "UPDATE users SET name=?,bio=?,bubble=?,name_style=?,avatar_key=?,cover_key=?,cover_type=?,gender=?,birthday=?,city=?,region=?,vehicle=?,title=? WHERE id=?"
  ).bind(name,bio,bubble,nameStyle,avatarKey,coverKey,coverType,f("gender",10),f("birthday",10),f("city",30),f("region",30),f("vehicle",30),f("title",30),user.id).run();
  const fresh = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
  return json({ ok: true, user: publicUser(fresh) });
}

async function handleUserProfile(env, userId) {
  const u = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first();
  if (!u) return err("用户不存在", 404);
  const counts = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM posts WHERE user_id = ?) AS posts," +
    " (SELECT COUNT(*) FROM messages WHERE sender_id = ?) AS messages," +
    " (SELECT COUNT(*) FROM friends WHERE friend_id = ?) AS followers"
  ).bind(userId, userId, userId).first();
  const out = publicUser(u);
  out.stats = counts;
  out.badges = badgesOf(out.level, counts); out.age=ageOf(out.birthday); out.zodiac=zodiac(out.birthday);
  return json({ ok: true, user: out });
}

function badgesOf(level, counts) {
  const list = [];
  list.push({ icon: "🌱", name: "初信之光", lit: true });
  list.push({ icon: "🕊️", name: "和平使者", lit: (counts.messages || 0) >= 10 });
  list.push({ icon: "⭐", name: "星光家人", lit: level >= 3 });
  list.push({ icon: "🔥", name: "火热的心", lit: (counts.posts || 0) >= 5 });
  list.push({ icon: "💎", name: "钻石会员", lit: level >= 5 });
  list.push({ icon: "👑", name: "荣耀冠冕", lit: level >= 10 });
  list.push({ icon: "🏆", name: "得胜者", lit: (counts.followers || 0) >= 10 });
  list.push({ icon: "⛵", name: "方舟家人", lit: (counts.messages || 0) >= 100 });
  return list;
}

// ---------- 好友（星语号搜索 / 二维码加好友） ----------
async function handleSearchUsers(env, q) {
  const like = "%" + q + "%";
  const rows = await env.DB.prepare(
    "SELECT * FROM users WHERE xingyu_no = ? OR email = ? OR name LIKE ? LIMIT 20"
  ).bind(q, q.toLowerCase(), like).all();
  return json({ ok: true, users: (rows.results || []).map(publicUser) });
}

async function handleAddFriend(request, env, user) {
  const body = await readJson(request);
  let friendId = parseInt(body.friend_id, 10);
  if (!friendId && body.xingyu_no) {
    const f = await env.DB.prepare("SELECT id FROM users WHERE xingyu_no = ?")
      .bind(String(body.xingyu_no).trim().toUpperCase()).first();
    if (f) friendId = f.id;
  }
  if (!friendId) return err("没找到这个星语号");
  if (friendId === user.id) return err("不能加自己为好友");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)"
  ).bind(user.id, friendId, now()).run();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)"
  ).bind(friendId, user.id, now()).run();
  await addXp(env, user.id, 5);
  return json({ ok: true });
}

async function handleFriends(env, user) {
  const rows = await env.DB.prepare(
    "SELECT u.* FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.name"
  ).bind(user.id).all();
  return json({ ok: true, friends: (rows.results || []).map(publicUser) });
}

// ---------- 聊天室 ----------
async function handleCreateRoom(request, env, user) {
  const body = await readJson(request);
  const name = cleanName(body.name, "星语聊天室");
  let code = randCode(6);
  for (let i = 0; i < 5; i++) {
    const dup = await env.DB.prepare("SELECT id FROM rooms WHERE invite_code = ?").bind(code).first();
    if (!dup) break;
    code = randCode(6);
  }
  const res = await env.DB.prepare(
    "INSERT INTO rooms (name, invite_code, owner_id, created_at) VALUES (?, ?, ?, ?)"
  ).bind(name, code, user.id, now()).run();
  const roomId = res.meta.last_row_id;
  await env.DB.prepare("INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)")
    .bind(roomId, user.id, now()).run();
  return json({ ok: true, room: { id: roomId, name: name, invite_code: code, owner_id: user.id } });
}

async function handleJoinRoom(request, env, user) {
  const body = await readJson(request);
  const code = String(body.invite_code || "").trim().toUpperCase();
  const room = await env.DB.prepare("SELECT * FROM rooms WHERE invite_code = ?").bind(code).first();
  if (!room) return err("邀请码不对，没找到这个聊天室", 404);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)"
  ).bind(room.id, user.id, now()).run();
  return json({ ok: true, room: room });
}

async function handleRooms(env, user) {
  const rows = await env.DB.prepare(
    "SELECT r.*, (SELECT COUNT(*) FROM room_members m2 WHERE m2.room_id = r.id) AS member_count," +
    " (SELECT content FROM messages WHERE room_id = r.id AND recalled = 0 ORDER BY id DESC LIMIT 1) AS last_text," +
    " (SELECT type FROM messages WHERE room_id = r.id AND recalled = 0 ORDER BY id DESC LIMIT 1) AS last_type," +
    " (SELECT created_at FROM messages WHERE room_id = r.id ORDER BY id DESC LIMIT 1) AS last_at" +
    " FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE m.user_id = ?" +
    " ORDER BY COALESCE(last_at, r.created_at) DESC"
  ).bind(user.id).all();
  return json({ ok: true, rooms: rows.results || [] });
}

async function requireMember(env, roomId, userId) {
  const row = await env.DB.prepare(
    "SELECT 1 AS ok FROM room_members WHERE room_id = ? AND user_id = ?"
  ).bind(roomId, userId).first();
  return !!row;
}

async function handleMessages(env, user, roomId, afterId) {
  if (!(await requireMember(env, roomId, user.id))) return err("你不在这个聊天室", 403);
  const rows = await env.DB.prepare(
    "SELECT m.*, u.name AS sender_name, u.xingyu_no AS sender_no, u.avatar_key AS sender_avatar," +
    " u.name_style AS sender_style, u.xp AS sender_xp, u.title AS sender_title" +
    " FROM messages m JOIN users u ON u.id = m.sender_id" +
    " WHERE m.room_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT 200"
  ).bind(roomId, afterId || 0).all();
  const messages = (rows.results || []).map((m) => ({
    id: m.id, room_id: m.room_id, sender_id: m.sender_id,
    sender_name: m.sender_name, sender_no: m.sender_no,
    sender_avatar: m.sender_avatar ? "/media/" + m.sender_avatar : null,
    sender_style: m.sender_style, sender_level: levelOf(m.sender_xp || 0), sender_title: m.sender_title || "",
    type: m.type, content: m.recalled ? "" : m.content,
    media_url: (!m.recalled && m.media_key) ? "/media/" + m.media_key : null,
    media_mime: m.media_mime, media_size: m.media_size, duration: m.duration,
    bubble: m.bubble, color: m.color||'', recalled: !!m.recalled, created_at: m.created_at,
  }));
  return json({ ok: true, messages: messages });
}

async function handleSendMessage(request, env, user, roomId) {
  if (!(await requireMember(env, roomId, user.id))) return err("你不在这个聊天室", 403);
  const body = await readJson(request);
  const type = ["text","image","video","voice","location","sticker"].indexOf(body.type)>=0?body.type:"text";
  const content = String(body.content || "").slice(0, 4000);
  if (type === "text" && !content.trim()) return err("消息不能为空");
  if (["image","video","voice"].indexOf(type)>=0 && !body.media_key) return err("媒体还没上传完");
  const res = await env.DB.prepare(
    "INSERT INTO messages (room_id,sender_id,type,content,media_key,media_mime,media_size,duration,bubble,color,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(
    roomId, user.id, type, content,
    body.media_key ? String(body.media_key).slice(0, 300) : null,
    body.media_mime ? String(body.media_mime).slice(0, 100) : null,
    parseInt(body.media_size, 10) || 0,
    parseInt(body.duration, 10) || 0,
    String(body.bubble || user.bubble || "star").slice(0,30), String(body.color||"").slice(0,20), now()
  ).run();
  await addXp(env, user.id, 2);
  return json({ ok: true, message_id: res.meta.last_row_id });
}

async function handleRecall(env, user, messageId) {
  const m = await env.DB.prepare("SELECT * FROM messages WHERE id = ?").bind(messageId).first();
  if (!m) return err("消息不存在", 404);
  if (m.sender_id !== user.id) return err("只能撤回自己的消息", 403);
  if (now() - m.created_at > 2 * 60 * 1000) return err("超过 2 分钟不能撤回了");
  await env.DB.prepare("UPDATE messages SET recalled = 1, content = '', media_key = NULL WHERE id = ?")
    .bind(messageId).run();
  return json({ ok: true });
}

// ---------- D1 分片媒体存储（免费方案，不用 R2） ----------
// 前端把文件切成 900KB 一片逐片 PUT，存进 media_chunks 表（BLOB）；
// 播放走 /media/<key>，按片拼接流式返回，支持 Range 边下边播。
// D1 免费总量 5GB，长视频请先压缩再发（1 小时压缩后约 75MB）。
const PART_SIZE = 900 * 1024;
const MAX_MEDIA_SIZE = 200 * 1024 * 1024;

async function ensureMediaTables(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS media_files (media_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL," +
    " filename TEXT, mime TEXT, total_size INTEGER NOT NULL DEFAULT 0, part_size INTEGER NOT NULL," +
    " parts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'uploading', created_at INTEGER NOT NULL)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS media_chunks (media_key TEXT NOT NULL, part_number INTEGER NOT NULL," +
    " data BLOB NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (media_key, part_number))"
  ).run();
}

async function handleUploadInit(request, env, user) {
  await ensureMediaTables(env);
  const body = await readJson(request);
  const mime = String(body.mime || "application/octet-stream").slice(0, 100);
  const size = parseInt(body.size, 10) || 0;
  if (size <= 0) return err("文件是空的");
  if (size > MAX_MEDIA_SIZE) return err("文件超过 200MB，免费存储容量有限，请先压缩视频再发");
  const filename = String(body.filename || "file").slice(0, 120);
  const ext = (filename.split(".").pop() || "bin").replace(/[^a-zA-Z0-9]/g, "").slice(0, 10) || "bin";
  const kind = mime.indexOf("video/") === 0 ? "video"
    : mime.indexOf("image/") === 0 ? "image"
    : mime.indexOf("audio/") === 0 ? "voice" : "file";
  const key = kind + "/" + user.id + "/" + now() + "-" + randHex(6) + "." + ext;
  const parts = Math.ceil(size / PART_SIZE);
  await env.DB.prepare(
    "INSERT INTO media_files (media_key, user_id, filename, mime, total_size, part_size, parts, created_at)" +
    " VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(key, user.id, filename, mime, size, PART_SIZE, parts, now()).run();
  // upload_id 直接用 media_key 的随机段，前端接口不变
  return json({ ok: true, upload_id: key, media_key: key, part_size: PART_SIZE, parts: parts });
}

async function handleUploadPart(request, env, user, uploadId, partNumber) {
  await ensureMediaTables(env);
  const key = decodeURIComponent(uploadId);
  const f = await env.DB.prepare(
    "SELECT * FROM media_files WHERE media_key = ? AND user_id = ? AND status = 'uploading'"
  ).bind(key, user.id).first();
  if (!f) return err("上传任务不存在或已结束", 404);
  if (partNumber < 1 || partNumber > f.parts) return err("分片编号不对");
  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength > PART_SIZE) return err("分片大小不对");
  await env.DB.prepare(
    "INSERT OR REPLACE INTO media_chunks (media_key, part_number, data, size) VALUES (?, ?, ?, ?)"
  ).bind(key, partNumber, buf, buf.byteLength).run();
  return json({ ok: true, part_number: partNumber, size: buf.byteLength });
}

async function handleUploadComplete(request, env, user, uploadId) {
  await ensureMediaTables(env);
  const key = decodeURIComponent(uploadId);
  const f = await env.DB.prepare("SELECT * FROM media_files WHERE media_key = ? AND user_id = ?")
    .bind(key, user.id).first();
  if (!f) return err("上传任务不存在", 404);
  if (f.status === "done") return json({ ok: true, media_key: key, media_url: "/media/" + key });
  const agg = await env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS total FROM media_chunks WHERE media_key = ?"
  ).bind(key).first();
  if (!agg || agg.n !== f.parts) return err("分片还没传完（" + (agg ? agg.n : 0) + "/" + f.parts + "）");
  if (agg.total !== f.total_size) return err("文件大小对不上，请重新上传");
  await env.DB.prepare("UPDATE media_files SET status = 'done' WHERE media_key = ?").bind(key).run();
  return json({ ok: true, media_key: key, media_url: "/media/" + key });
}

async function handleUploadAbort(env, user, uploadId) {
  await ensureMediaTables(env);
  const key = decodeURIComponent(uploadId);
  const f = await env.DB.prepare("SELECT * FROM media_files WHERE media_key = ? AND user_id = ?")
    .bind(key, user.id).first();
  if (!f) return err("上传任务不存在", 404);
  await env.DB.prepare("DELETE FROM media_chunks WHERE media_key = ?").bind(key).run();
  await env.DB.prepare("DELETE FROM media_files WHERE media_key = ?").bind(key).run();
  return json({ ok: true });
}

// ---------- 媒体播放/下载（D1 分片拼接流，Range 支持） ----------
async function handleMedia(request, env, key) {
  await ensureMediaTables(env);
  const f = await env.DB.prepare(
    "SELECT * FROM media_files WHERE media_key = ? AND status = 'done'"
  ).bind(key).first();
  if (!f) return err("文件不存在", 404);
  const total = f.total_size;
  let start = 0, end = total - 1, partial = false;
  const rangeHeader = request.headers.get("Range");
  if (rangeHeader) {
    const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (m && (m[1] || m[2])) {
      if (m[1]) start = parseInt(m[1], 10);
      else start = Math.max(0, total - parseInt(m[2], 10));
      if (m[1] && m[2]) end = Math.min(total - 1, parseInt(m[2], 10));
      if (start > end || start >= total) {
        return new Response(null, { status: 416, headers: Object.assign({}, CORS, { "Content-Range": "bytes */" + total }) });
      }
      partial = true;
    }
  }
  const firstPart = Math.floor(start / f.part_size) + 1;
  const lastPart = Math.floor(end / f.part_size) + 1;
  const db = env.DB;
  const stream = new ReadableStream({
    async start(controller) {
      try {
        for (let pn = firstPart; pn <= lastPart; pn++) {
          const row = await db.prepare(
            "SELECT data FROM media_chunks WHERE media_key = ? AND part_number = ?"
          ).bind(key, pn).first();
          if (!row || !row.data) { controller.error(new Error("分片缺失")); return; }
          let bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
          const partStart = (pn - 1) * f.part_size;
          const from = Math.max(0, start - partStart);
          const to = Math.min(bytes.length, end - partStart + 1);
          if (from > 0 || to < bytes.length) bytes = bytes.subarray(from, to);
          controller.enqueue(bytes);
        }
        controller.close();
      } catch (e) { controller.error(e); }
    },
  });
  const headers = new Headers(CORS);
  headers.set("Content-Type", f.mime || "application/octet-stream");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "public, max-age=86400");
  headers.set("Content-Length", String(end - start + 1));
  if (partial) headers.set("Content-Range", "bytes " + start + "-" + end + "/" + total);
  return new Response(stream, { status: partial ? 206 : 200, headers: headers });
}

// ---------- 朋友圈 ----------
async function handlePosts(env, user) {
  const rows = await env.DB.prepare(
    "SELECT p.*, u.name AS author_name, u.xingyu_no AS author_no, u.avatar_key AS author_avatar," +
    " u.name_style AS author_style, u.xp AS author_xp, u.title AS author_title," +
    " (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id) AS like_count," +
    " (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id AND user_id = ?) AS liked_by_me" +
    " FROM posts p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT 50"
  ).bind(user.id).all();
  const posts = [];
  for (const p of rows.results || []) {
    const comments = await env.DB.prepare(
      "SELECT c.*, u.name AS author_name FROM post_comments c JOIN users u ON u.id = c.user_id" +
      " WHERE c.post_id = ? ORDER BY c.id ASC LIMIT 50"
    ).bind(p.id).all();
    posts.push({
      id: p.id, user_id: p.user_id, author_name: p.author_name, author_no: p.author_no,
      author_avatar: p.author_avatar ? "/media/" + p.author_avatar : null,
      author_style: p.author_style, author_level: levelOf(p.author_xp || 0), author_title: p.author_title || "",
      content: p.content, color: p.color||'', voice_url: p.voice_key?"/media/"+p.voice_key:null, media_type: p.media_type,
      media_url: p.media_key ? "/media/" + p.media_key : null,
      like_count: p.like_count, liked_by_me: !!p.liked_by_me,
      comments: comments.results || [], created_at: p.created_at,
    });
  }
  return json({ ok: true, posts: posts });
}

async function handleCreatePost(request, env, user) {
  const body = await readJson(request);
  const content = String(body.content || "").slice(0, 2000);
  if (!content.trim() && !body.media_key && !body.voice_key) return err("写点什么或发张图/视频吧");
  const res = await env.DB.prepare(
    "INSERT INTO posts (user_id,content,media_key,media_type,media_mime,color,voice_key,created_at) VALUES (?,?,?,?,?,?,?,?)"
  ).bind(
    user.id, content,
    body.media_key ? String(body.media_key).slice(0, 300) : null,
    body.media_type ? String(body.media_type).slice(0, 20) : null,
    body.media_mime?String(body.media_mime).slice(0,100):null, String(body.color||"").slice(0,20), body.voice_key?String(body.voice_key).slice(0,300):null, now()).run();
  await addXp(env, user.id, 5);
  return json({ ok: true, post_id: res.meta.last_row_id });
}

async function handleLikePost(env, user, postId) {
  const existing = await env.DB.prepare(
    "SELECT 1 AS ok FROM post_likes WHERE post_id = ? AND user_id = ?"
  ).bind(postId, user.id).first();
  if (existing) {
    await env.DB.prepare("DELETE FROM post_likes WHERE post_id = ? AND user_id = ?")
      .bind(postId, user.id).run();
    return json({ ok: true, liked: false });
  }
  await env.DB.prepare("INSERT INTO post_likes (post_id, user_id, created_at) VALUES (?, ?, ?)")
    .bind(postId, user.id, now()).run();
  return json({ ok: true, liked: true });
}

async function handleCommentPost(request, env, user, postId) {
  const body = await readJson(request);
  const content = String(body.content || "").trim().slice(0, 500);
  if (!content && !body.media_key && !body.voice_key) return err("评论不能为空");
  const res = await env.DB.prepare(
    "INSERT INTO post_comments (post_id,user_id,content,media_key,media_type,color,voice_key,created_at) VALUES (?,?,?,?,?,?,?,?)"
  ).bind(postId,user.id,content,body.media_key?String(body.media_key).slice(0,300):null,
    body.media_type?String(body.media_type).slice(0,20):null,String(body.color||"").slice(0,20),
    body.voice_key?String(body.voice_key).slice(0,300):null,now()).run();
  await addXp(env, user.id, 2);
  return json({ ok: true, comment_id: res.meta.last_row_id });
}


// ---------- 私聊 / 通话信令 / 视频号 ----------
async function handleDm(request,env,user){
  const body=await readJson(request);const fid=parseInt(body.friend_id,10);
  if(!fid||fid===user.id)return err("好友不对");
  const f=await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(fid).first();
  if(!f)return err("好友不存在",404);
  const key=[user.id,fid].sort((a,b)=>a-b).join("-");
  let room=await env.DB.prepare("SELECT * FROM rooms WHERE dm_key=?").bind(key).first();
  if(!room){
    const res=await env.DB.prepare("INSERT INTO rooms (name,invite_code,owner_id,created_at,kind,dm_key) VALUES (?,?,?,?,?,?)")
      .bind(f.name,randCode(8),user.id,now(),"dm",key).run();
    room=await env.DB.prepare("SELECT * FROM rooms WHERE id=?").bind(res.meta.last_row_id).first();
    await env.DB.prepare("INSERT OR IGNORE INTO room_members (room_id,user_id,joined_at) VALUES (?,?,?)").bind(room.id,user.id,now()).run();
    await env.DB.prepare("INSERT OR IGNORE INTO room_members (room_id,user_id,joined_at) VALUES (?,?,?)").bind(room.id,fid,now()).run();
  }
  room.name=f.name;room.peer=publicUser(f);
  return json({ok:true,room:room});
}
async function handleCallCreate(request,env,user){
  const body=await readJson(request);const roomId=parseInt(body.room_id,10);
  if(!(await requireMember(env,roomId,user.id)))return err("不在聊天室",403);
  const res=await env.DB.prepare("INSERT INTO calls (room_id,caller_id,kind,status,offer,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
    .bind(roomId,user.id,body.kind==="audio"?"audio":"video","ringing",JSON.stringify(body.offer||null),now(),now()).run();
  return json({ok:true,call_id:res.meta.last_row_id});
}
async function callRow(env,id){return env.DB.prepare("SELECT c.*,u.name AS caller_name,u.avatar_key AS caller_avatar,u.name_style AS caller_style,u.xp AS caller_xp,r.name AS room_name FROM calls c JOIN users u ON u.id=c.caller_id JOIN rooms r ON r.id=c.room_id WHERE c.id=?").bind(id).first();}
function callOut(c){return {id:c.id,room_id:c.room_id,caller_id:c.caller_id,caller_name:c.caller_name,caller_avatar:c.caller_avatar?"/media/"+c.caller_avatar:null,caller_style:c.caller_style,caller_level:levelOf(c.caller_xp||0),kind:c.kind,status:c.status,offer:c.offer?JSON.parse(c.offer):null,answer:c.answer?JSON.parse(c.answer):null,created_at:c.created_at};}
async function handleCallIncoming(env,user){
  const rows=await env.DB.prepare("SELECT c.* FROM calls c JOIN room_members m ON m.room_id=c.room_id WHERE m.user_id=? AND c.caller_id!=? AND c.status='ringing' AND c.created_at>? ORDER BY c.id DESC LIMIT 1")
    .bind(user.id,user.id,now()-60000).all();
  if(!rows.results||!rows.results.length)return json({ok:true,call:null});
  return json({ok:true,call:callOut(await callRow(env,rows.results[0].id))});
}
async function handleCallGet(env,user,id){
  const c=await callRow(env,id);if(!c)return err("通话不存在",404);
  if(!(await requireMember(env,c.room_id,user.id)))return err("无权",403);
  const ice=await env.DB.prepare("SELECT * FROM call_ice WHERE call_id=? AND user_id!=? ORDER BY id ASC").bind(id,user.id).all();
  const out=callOut(c);out.ice=(ice.results||[]).map(r=>({id:r.id,candidate:JSON.parse(r.candidate)}));
  return json({ok:true,call:out});
}
async function handleCallUpdate(request,env,user,id){
  const c=await callRow(env,id);if(!c)return err("通话不存在",404);
  if(!(await requireMember(env,c.room_id,user.id)))return err("无权",403);
  const body=await readJson(request);
  if(body.candidate){await env.DB.prepare("INSERT INTO call_ice (call_id,user_id,candidate,created_at) VALUES (?,?,?,?)").bind(id,user.id,JSON.stringify(body.candidate),now()).run();}
  if(body.answer){await env.DB.prepare("UPDATE calls SET answer=?,status='accepted',updated_at=? WHERE id=?").bind(JSON.stringify(body.answer),now(),id).run();}
  if(body.status&&["accepted","rejected","ended"].indexOf(body.status)>=0){
    await env.DB.prepare("UPDATE calls SET status=?,updated_at=? WHERE id=?").bind(body.status,now(),id).run();}
  return json({ok:true});
}
const VIDEO_CATS={"电影":"mediatype:movies AND collection:feature_films","电视剧":"mediatype:movies AND (television OR tv)","动漫":"mediatype:movies AND (animation OR anime OR cartoon)","短剧":"mediatype:movies AND (short film)","动画电影":"mediatype:movies AND animation AND feature","短视频":"mediatype:movies"};
async function refreshArchive(env){
  try{
    const row=await env.DB.prepare("SELECT v FROM kv WHERE k='video_refresh'").bind().first().catch(()=>null);
    if(row&&now()-parseInt(row.v,10)<6*3600*1000)return;
    for(const cat of Object.keys(VIDEO_CATS)){
      const q=encodeURIComponent(VIDEO_CATS[cat]+" AND licenseurl:*");
      const r=await fetch("https://archive.org/advancedsearch.php?q="+q+"&fl[]=identifier&fl[]=title&rows=6&sort[]=downloads+desc&output=json");
      if(!r.ok)continue;const d=await r.json();
      for(const doc of ((d.response&&d.response.docs)||[])){
        if(!doc.identifier)continue;
        await env.DB.prepare("INSERT OR IGNORE INTO videos (user_id,title,category,source,external_id,embed_url,created_at) VALUES (NULL,?,?,?,?,?,?)")
          .bind(String(doc.title||doc.identifier).slice(0,120),cat,"archive","archive:"+doc.identifier,"https://archive.org/embed/"+doc.identifier,now()).run();
      }
    }
    await env.DB.prepare("INSERT OR REPLACE INTO kv (k,v) VALUES ('video_refresh',?)").bind(String(now())).run();
  }catch(e){}
}
async function handleVideos(env,user,cat){
  await refreshArchive(env);
  const rows=cat&&cat!=="全部"
    ?await env.DB.prepare("SELECT v.*,u.name AS author_name,(SELECT COUNT(*) FROM video_likes WHERE video_id=v.id) AS like_count,(SELECT COUNT(*) FROM video_likes WHERE video_id=v.id AND user_id=?) AS liked FROM videos v LEFT JOIN users u ON u.id=v.user_id WHERE v.category=? ORDER BY v.id DESC LIMIT 50").bind(user.id,cat).all()
    :await env.DB.prepare("SELECT v.*,u.name AS author_name,(SELECT COUNT(*) FROM video_likes WHERE video_id=v.id) AS like_count,(SELECT COUNT(*) FROM video_likes WHERE video_id=v.id AND user_id=?) AS liked FROM videos v LEFT JOIN users u ON u.id=v.user_id ORDER BY v.id DESC LIMIT 50").bind(user.id).all();
  const videos=[];
  for(const v of rows.results||[]){
    const cs=await env.DB.prepare("SELECT c.*,u.name AS author_name FROM video_comments c JOIN users u ON u.id=c.user_id WHERE c.video_id=? ORDER BY c.id ASC LIMIT 30").bind(v.id).all();
    videos.push({id:v.id,title:v.title,category:v.category,source:v.source,author_name:v.author_name||"Archive.org 公开馆藏",
      media_url:v.media_key?"/media/"+v.media_key:null,embed_url:v.embed_url,like_count:v.like_count,liked:!!v.liked,
      comments:cs.results||[],created_at:v.created_at});
  }
  return json({ok:true,videos:videos,categories:Object.keys(VIDEO_CATS)});
}
async function handleCreateVideo(request,env,user){
  const body=await readJson(request);
  if(!body.media_key)return err("先上传视频");
  const res=await env.DB.prepare("INSERT INTO videos (user_id,title,category,media_key,media_mime,source,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(user.id,String(body.title||"我的视频").slice(0,120),String(body.category||"短视频").slice(0,20),
    String(body.media_key).slice(0,300),String(body.media_mime||"video/mp4").slice(0,100),"upload",now()).run();
  await addXp(env,user.id,10);
  return json({ok:true,video_id:res.meta.last_row_id});
}

// ---------- 路由 ----------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    try {
      await ensureSchema(env);
      if (path === "/" || path === "/index.html") {
        return new Response(HTML, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      if (path === "/api/health") {
        return json({ ok: true, app: "星聊服务器版", db: !!env.DB, media: "d1-chunks", time: now() });
      }
      if (path.indexOf("/media/") === 0) {
        return handleMedia(request, env, decodeURIComponent(path.slice(7)));
      }
      if (path === "/api/register" && request.method === "POST") return handleRegister(request, env);
      if (path === "/api/login" && request.method === "POST") return handleLogin(request, env);

      const user = await currentUser(request, env);
      if (!user) return err("请先登录", 401);

      if (path === "/api/me" && request.method === "GET") {
        const out = publicUser(user);
        const counts = await env.DB.prepare(
          "SELECT (SELECT COUNT(*) FROM posts WHERE user_id = ?) AS posts," +
          " (SELECT COUNT(*) FROM messages WHERE sender_id = ?) AS messages," +
          " (SELECT COUNT(*) FROM friends WHERE friend_id = ?) AS followers"
        ).bind(user.id, user.id, user.id).first();
        out.stats = counts;
        out.badges = badgesOf(out.level, counts); out.age=ageOf(out.birthday); out.zodiac=zodiac(out.birthday);
        return json({ ok: true, user: out });
      }
      if (path === "/api/profile" && request.method === "POST") return handleProfile(request, env, user);
      if (path === "/api/users/search") return handleSearchUsers(env, url.searchParams.get("q") || "");
      const userMatch = /^\/api\/users\/(\d+)$/.exec(path);
      if (userMatch) return handleUserProfile(env, parseInt(userMatch[1], 10));
      if (path === "/api/friends" && request.method === "GET") return handleFriends(env, user);
      if (path === "/api/friends" && request.method === "POST") return handleAddFriend(request, env, user);

      if (path === "/api/rooms" && request.method === "GET") return handleRooms(env, user);
      if (path === "/api/rooms" && request.method === "POST") return handleCreateRoom(request, env, user);
      if (path === "/api/rooms/join" && request.method === "POST") return handleJoinRoom(request, env, user);
      const memMatch = /^\/api\/rooms\/(\d+)\/members$/.exec(path);
      if (memMatch && request.method === "GET") {
        const rid = parseInt(memMatch[1], 10);
        const mine = await env.DB.prepare("SELECT 1 AS ok FROM room_members WHERE room_id=? AND user_id=?").bind(rid, user.id).first();
        if (!mine) return err("你不在这个聊天室", 403);
        const rows = await env.DB.prepare(
          "SELECT u.id,u.name,u.xingyu_no,u.avatar_key,u.name_style,u.xp,u.title FROM room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? ORDER BY m.joined_at ASC"
        ).bind(rid).all();
        return json({ ok: true, members: (rows.results || []).map(u => ({
          id: u.id, name: u.name, xingyu_no: u.xingyu_no,
          avatar_url: u.avatar_key ? "/media/" + u.avatar_key : null,
          name_style: u.name_style, level: levelOf(u.xp || 0), title: u.title || "",
        })) });
      }
      const msgMatch = /^\/api\/rooms\/(\d+)\/messages$/.exec(path);
      if (msgMatch && request.method === "GET") {
        return handleMessages(env, user, parseInt(msgMatch[1], 10),
          parseInt(url.searchParams.get("after") || "0", 10));
      }
      if (msgMatch && request.method === "POST") {
        return handleSendMessage(request, env, user, parseInt(msgMatch[1], 10));
      }
      const recallMatch = /^\/api\/messages\/(\d+)\/recall$/.exec(path);
      if (recallMatch && request.method === "POST") {
        return handleRecall(env, user, parseInt(recallMatch[1], 10));
      }

      if (path === "/api/upload/init" && request.method === "POST") return handleUploadInit(request, env, user);
      const partMatch = /^\/api\/upload\/(.+)\/part\/(\d+)$/.exec(path);
      if (partMatch && request.method === "PUT") {
        return handleUploadPart(request, env, user, partMatch[1], parseInt(partMatch[2], 10));
      }
      const completeMatch = /^\/api\/upload\/(.+)\/complete$/.exec(path);
      if (completeMatch && request.method === "POST") return handleUploadComplete(request, env, user, completeMatch[1]);
      const abortMatch = /^\/api\/upload\/(.+)\/abort$/.exec(path);
      if (abortMatch && request.method === "POST") return handleUploadAbort(env, user, abortMatch[1]);

      if (path === "/api/posts" && request.method === "GET") return handlePosts(env, user);
      if (path === "/api/posts" && request.method === "POST") return handleCreatePost(request, env, user);
      const likeMatch = /^\/api\/posts\/(\d+)\/like$/.exec(path);
      if (likeMatch && request.method === "POST") return handleLikePost(env, user, parseInt(likeMatch[1], 10));
      const commentMatch = /^\/api\/posts\/(\d+)\/comments$/.exec(path);
      if (commentMatch && request.method === "POST") {
        return handleCommentPost(request, env, user, parseInt(commentMatch[1], 10));
      }


      if (path === "/api/dm" && request.method === "POST") return handleDm(request, env, user);
      if (path === "/api/calls" && request.method === "POST") return handleCallCreate(request, env, user);
      if (path === "/api/calls/incoming" && request.method === "GET") return handleCallIncoming(env, user);
      const callMatch = /^\/api\/calls\/(\d+)$/.exec(path);
      if (callMatch && request.method === "GET") return handleCallGet(env, user, parseInt(callMatch[1],10));
      if (callMatch && request.method === "POST") return handleCallUpdate(request, env, user, parseInt(callMatch[1],10));
      if (path === "/api/videos" && request.method === "GET") return handleVideos(env, user, url.searchParams.get("cat") || "全部");
      if (path === "/api/videos" && request.method === "POST") return handleCreateVideo(request, env, user);
      if (path === "/api/videos/refresh" && request.method === "POST") { await env.DB.prepare("DELETE FROM kv WHERE k='video_refresh'").run(); await refreshArchive(env); return json({ok:true}); }
      const vLike = /^\/api\/videos\/(\d+)\/like$/.exec(path);
      if (vLike && request.method === "POST") {
        const vid=parseInt(vLike[1],10);
        const ex=await env.DB.prepare("SELECT 1 AS ok FROM video_likes WHERE video_id=? AND user_id=?").bind(vid,user.id).first();
        if(ex)await env.DB.prepare("DELETE FROM video_likes WHERE video_id=? AND user_id=?").bind(vid,user.id).run();
        else await env.DB.prepare("INSERT INTO video_likes (video_id,user_id,created_at) VALUES (?,?,?)").bind(vid,user.id,now()).run();
        return json({ok:true,liked:!ex});
      }
      const vComment = /^\/api\/videos\/(\d+)\/comments$/.exec(path);
      if (vComment && request.method === "POST") {
        const body=await readJson(request);const content=String(body.content||"").trim().slice(0,500);
        if(!content)return err("评论不能为空");
        await env.DB.prepare("INSERT INTO video_comments (video_id,user_id,content,created_at) VALUES (?,?,?,?)").bind(parseInt(vComment[1],10),user.id,content,now()).run();
        return json({ok:true});
      }
      return err("接口不存在", 404);
    } catch (e) {
      return err("服务器出错：" + (e && e.message ? e.message : String(e)), 500);
    }
  },
};

// ---------- 内嵌前端单页（原创界面） ----------
const HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>星聊 · 星语服务器版</title>
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#eef2ff;min-height:100vh;background:radial-gradient(900px 500px at 85% -5%,rgba(245,196,81,.20),transparent 60%),radial-gradient(800px 600px at -10% 30%,rgba(64,90,220,.35),transparent 60%),linear-gradient(180deg,#0a1436 0%,#08102c 55%,#060d26 100%);background-attachment:fixed}
button{font-family:inherit;cursor:pointer;border:none}
input,textarea,select{font-family:inherit}
.wrap{max-width:520px;margin:0 auto;padding:14px 14px 96px}
h1{font-size:30px;text-align:center;margin:26px 0 4px;letter-spacing:2px;text-shadow:0 0 22px rgba(245,196,81,.55)}
.sub{text-align:center;color:#a9baf0;font-size:13px;margin-bottom:18px}
.logo{width:74px;height:74px;margin:34px auto 6px;border-radius:22px;display:flex;align-items:center;justify-content:center;font-size:38px;color:#ffe9a8;background:linear-gradient(145deg,#16265e,#0c183f);border:1px solid rgba(245,196,81,.65);box-shadow:0 0 0 4px rgba(245,196,81,.12),0 0 34px rgba(245,196,81,.55),inset 0 0 24px rgba(245,196,81,.25)}
.card{background:linear-gradient(160deg,rgba(38,56,130,.55),rgba(13,24,64,.72));border:1px solid rgba(150,175,255,.22);border-radius:20px;padding:16px;margin-bottom:12px;box-shadow:0 10px 28px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.08)}
.field{width:100%;padding:13px 14px;border-radius:13px;border:1px solid rgba(160,185,255,.30);background:rgba(4,10,34,.55);color:#fff;margin-bottom:10px;font-size:15px;outline:none}
.field:focus{border-color:#f5c451;box-shadow:0 0 0 3px rgba(245,196,81,.22)}
.btn{display:block;width:100%;padding:14px;border-radius:14px;background:linear-gradient(135deg,#ffd76a,#f5a623 55%,#e8930c);color:#2a1c00;font-weight:800;font-size:16px;box-shadow:0 6px 20px rgba(245,166,35,.45),inset 0 1px 0 #fff8}
.btn2{background:linear-gradient(160deg,rgba(52,74,160,.75),rgba(20,34,88,.85));color:#eaf0ff;border:1px solid rgba(150,175,255,.35);box-shadow:none}
.small{font-size:12px;color:#9fb0e8;text-align:center;margin-top:10px;line-height:1.6}
.link{color:#ffd76a;background:none;font-size:13px;font-weight:700}
.hidden{display:none!important}
.topbar{display:flex;align-items:center;gap:9px;padding:8px 0 13px;border-bottom:1px solid rgba(150,175,255,.16);margin-bottom:12px}
.topbar .title{font-size:20px;font-weight:800;flex:1;min-width:0}
.topbar .title .tsub{display:block;font-size:12px;font-weight:400;color:#9fb0e8;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pill{background:linear-gradient(160deg,rgba(52,74,160,.8),rgba(20,34,88,.9));color:#fff;padding:10px 15px;border-radius:999px;font-size:13px;font-weight:700;border:1px solid rgba(150,175,255,.30);white-space:nowrap}
.pill.gold{background:linear-gradient(135deg,#ffd76a,#f5a623);color:#2a1c00;border-color:#ffe9a8;box-shadow:0 4px 16px rgba(245,166,35,.5)}
.pill.red{background:linear-gradient(135deg,#ff5f6d,#e53935);color:#fff;border-color:#ff8a94;box-shadow:0 4px 16px rgba(229,57,53,.45)}
.callbar{display:flex;gap:12px;margin:2px 0 14px}
.callbar button{flex:1;padding:17px 8px;border-radius:999px;font-size:17px;font-weight:800;letter-spacing:1px}
.callbar .ca{background:linear-gradient(135deg,#0e9f7a,#077a5e);color:#eafff6;box-shadow:0 8px 24px rgba(14,159,122,.5),inset 0 1px 0 #fff6}
.callbar .cv{background:linear-gradient(135deg,#ffd76a,#f5a623);color:#2a1c00;box-shadow:0 8px 24px rgba(245,166,35,.55),inset 0 1px 0 #fff9}
.room{display:flex;gap:13px;align-items:center;width:100%;text-align:left;background:linear-gradient(160deg,rgba(38,56,130,.55),rgba(13,24,64,.72));border:1px solid rgba(150,175,255,.22);border-radius:20px;padding:15px;margin-bottom:11px;color:#fff;box-shadow:0 8px 22px rgba(0,0,0,.32)}
.avatar{width:52px;height:52px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:20px;color:#3a2400;background:radial-gradient(circle at 32% 28%,#fff3b0,#ffd76a 45%,#f5a623 78%,#c77b00);border:2px solid rgba(255,233,168,.9);box-shadow:0 0 0 3px rgba(245,196,81,.18),0 0 20px rgba(245,196,81,.65);overflow:hidden;position:relative}
.avatar img{width:100%;height:100%;object-fit:cover}
.avatar.big{width:88px;height:88px;font-size:36px;border-width:3px;margin:0 auto;box-shadow:0 0 0 5px rgba(245,196,81,.16),0 0 34px rgba(245,196,81,.85)}
.room .meta{flex:1;min-width:0}
.room .nm{font-weight:800;font-size:17px}
.room .last{color:#9fb0e8;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:3px}
.tabs{position:fixed;left:0;right:0;bottom:0;background:linear-gradient(180deg,rgba(16,28,72,.96),rgba(7,13,38,.98));border-top:1px solid rgba(245,196,81,.30);display:flex;z-index:20;box-shadow:0 -8px 26px rgba(0,0,0,.45)}
.tabs button{flex:1;background:none;color:#93a7e8;padding:9px 0 11px;font-size:13px}
.tabs button.on{color:#ffd76a;font-weight:800;text-shadow:0 0 14px rgba(245,196,81,.8)}
.tabs .ico{display:block;font-size:23px;margin-bottom:2px;filter:drop-shadow(0 2px 6px rgba(0,0,0,.5))}
.flash{background:linear-gradient(90deg,#ff5f6d,#ffc371,#7CFC9B,#4fc3f7,#b388ff,#ff5f6d);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 2.2s linear infinite;font-weight:800}
.flash-gold{background:linear-gradient(90deg,#8a5a00,#ffd700,#fff6c9,#ffd700,#8a5a00);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 1.8s linear infinite;font-weight:800}
.flash-ice{background:linear-gradient(90deg,#4fc3f7,#e1f5fe,#7c4dff,#4fc3f7);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 2.4s linear infinite;font-weight:800}
@keyframes flow{to{background-position:300% 0}}
.lv{display:inline-block;background:linear-gradient(135deg,#ffe082,#f5a623);color:#4a2c00;font-size:11px;font-weight:900;padding:3px 9px;border-radius:999px;box-shadow:0 0 12px rgba(245,196,81,.85),inset 0 1px 0 #fff9;white-space:nowrap}
.tbadge{display:inline-block;background:linear-gradient(135deg,#37d67a,#12994f);color:#eafff1;font-size:11px;font-weight:800;padding:4px 10px;border-radius:999px;box-shadow:0 0 12px rgba(55,214,122,.55),inset 0 1px 0 #fff7;white-space:nowrap}
.gbadge{display:inline-block;background:linear-gradient(135deg,#ffe082,#f5a623);color:#4a2c00;font-size:11px;font-weight:900;padding:4px 10px;border-radius:999px;box-shadow:0 0 12px rgba(245,196,81,.8),inset 0 1px 0 #fff9;white-space:nowrap}
.badge{display:inline-block;background:linear-gradient(135deg,#ffe082,#f5a623);color:#4a2c00;font-weight:800;border-radius:999px;padding:5px 11px;font-size:12px;margin:3px 4px 0 0;box-shadow:0 0 10px rgba(245,196,81,.55)}
.badge:nth-child(even){background:linear-gradient(135deg,#37d67a,#12994f);color:#eafff1;box-shadow:0 0 10px rgba(55,214,122,.5)}
.badge.dim{opacity:.32;filter:grayscale(.6)}
#chatLog{display:flex;flex-direction:column;gap:16px;padding:4px 0 10px}
.msg{max-width:94%;display:flex;gap:9px;align-items:flex-start}
.msg.me{flex-direction:row-reverse;align-self:flex-end;text-align:right}
.msg .mavatar{width:46px;height:46px;font-size:17px;flex:none}
.msg .mbody{min-width:0}
.msg .who{display:flex;align-items:center;gap:5px;flex-wrap:nowrap;white-space:nowrap;font-size:12px;margin-bottom:6px;overflow:hidden}
.msg.me .who{flex-direction:row-reverse}
.msg .who .tm{color:#8ea3e0;font-size:12px}
.msg .ops{display:flex;gap:14px;align-items:center;margin-top:7px}
.msg.me .ops{flex-direction:row-reverse}
.opbtn{background:rgba(20,34,88,.85);border:1px solid rgba(150,175,255,.4);color:#dbe6ff;border-radius:999px;padding:7px 15px;font-size:13px}
.speaklbl{color:#cdd8ff;font-size:13px;background:none}
.sticker{font-size:64px;line-height:1.1}
.loccard{background:linear-gradient(160deg,rgba(38,56,130,.7),rgba(13,24,64,.85));border:1px solid rgba(245,196,81,.45);border-radius:16px;padding:13px;min-width:205px;text-align:left}
.cover{height:190px;border-radius:20px;overflow:hidden;position:relative;background:radial-gradient(500px 220px at 80% 0%,rgba(245,196,81,.5),transparent 60%),linear-gradient(135deg,#1d2b6b,#7a2a6b);margin-bottom:12px;border:1px solid rgba(245,196,81,.4);box-shadow:0 12px 30px rgba(0,0,0,.4)}
.cover img,.cover video{width:100%;height:100%;object-fit:cover}
.panel{background:linear-gradient(180deg,rgba(22,38,96,.97),rgba(9,17,48,.98));border-top:1px solid rgba(245,196,81,.4);border-radius:20px 20px 0 0;padding:13px 14px 16px;margin:8px -14px -6px;box-shadow:0 -10px 30px rgba(0,0,0,.5)}
.panel .phead{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.panel .phead .pt{font-weight:800;font-size:16px}
.panel .phead .ps{color:#9fb0e8;font-size:12px;flex:1}
.moregrid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px 8px;text-align:center}
.moregrid button{background:none;color:#eaf0ff;font-size:13px;font-weight:700}
.moregrid .mi{display:flex;align-items:center;justify-content:center;width:62px;height:62px;margin:0 auto 7px;border-radius:18px;font-size:29px;background:linear-gradient(160deg,rgba(52,74,160,.8),rgba(20,34,88,.9));border:1px solid rgba(150,175,255,.3)}
.moregrid .mi.green{background:linear-gradient(145deg,#0e9f7a,#077a5e);box-shadow:0 6px 18px rgba(14,159,122,.5)}
.moregrid .mi.gold{background:linear-gradient(145deg,#ffd76a,#f5a623);box-shadow:0 6px 18px rgba(245,166,35,.55)}
.colordots{display:flex;align-items:center;gap:9px;margin-top:16px;flex-wrap:wrap}
.colordots .cl{color:#cdd8ff;font-size:13px}
.colordots button{width:34px;height:40px;border-radius:999px;border:2px solid rgba(255,255,255,.55);box-shadow:0 3px 10px rgba(0,0,0,.4)}
.longtip{color:#a9baf0;font-size:12px;line-height:1.65;margin-top:14px}
.emoji{font-size:27px;background:none;padding:7px}
.callbox{position:fixed;inset:0;background:radial-gradient(700px 420px at 50% 0%,rgba(245,196,81,.22),transparent 60%),rgba(4,8,28,.97);z-index:80;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:15px;padding:20px;text-align:center}
.callbox video{width:100%;max-width:420px;border-radius:20px;background:#000;border:1px solid rgba(245,196,81,.5)}
.callbox video.local{width:130px;position:absolute;right:16px;bottom:110px;border:2px solid #f5c451}
.catrow{display:flex;gap:8px;overflow-x:auto;padding:4px 0 13px}
.catrow button{flex:none}
.vid iframe{width:100%;aspect-ratio:16/9;border:0;border-radius:16px;background:#000}
.vid video{width:100%;border-radius:16px}
.bubble{display:inline-block;padding:12px 17px;border-radius:20px;font-size:16px;line-height:1.5;text-align:left;word-break:break-word;position:relative}
.b-star{background:linear-gradient(135deg,#27409e,#4a2a8a);border:1px solid #8fa2ff;box-shadow:0 0 16px rgba(124,140,255,.65)}
.b-gold{background:linear-gradient(135deg,#ffdf8a,#f5b93f 60%,#e8930c);color:#2a1c00;font-weight:600;box-shadow:0 0 20px rgba(245,196,81,.85),inset 0 1px 0 #fff9}
.b-rainbow{background:linear-gradient(120deg,#ff5f6d,#ffc371,#7CFC9B,#4fc3f7,#b388ff);background-size:300% 100%;animation:flow 3s linear infinite;color:#10142e;font-weight:600}
.b-angel{background:linear-gradient(135deg,#ffffff,#c9e7ff);color:#274b73;border:1px solid #fff;box-shadow:0 0 22px rgba(190,225,255,.95)}
.b-angel:after{content:"👼";position:absolute;top:-22px;right:-4px;font-size:24px;filter:drop-shadow(0 0 8px #bfe3ff)}
.b-ark{background:linear-gradient(135deg,#0f4c81,#38b2ac);border:1px solid #7fe7dc;box-shadow:0 0 16px rgba(56,178,172,.6)}
.b-ark:after{content:"🌈";position:absolute;top:-16px;right:-6px;font-size:19px}
.b-manger{background:linear-gradient(135deg,#3b2a12,#8a5a00);border:1px solid #ffd700;box-shadow:0 0 16px rgba(255,215,0,.55)}
.b-manger:after{content:"⭐";position:absolute;top:-16px;right:-6px;font-size:19px}
.b-dove{background:linear-gradient(135deg,#134e3e,#2e8b6e);border:1px solid #9be7c4}
.b-dove:after{content:"🕊️";position:absolute;top:-16px;right:-6px;font-size:19px}
.b-fire{background:linear-gradient(135deg,#7a1600,#ff7b00);box-shadow:0 0 18px rgba(255,123,0,.75)}
.b-ice{background:linear-gradient(135deg,#0b3556,#4fc3f7);box-shadow:0 0 18px rgba(79,195,247,.7)}
.b-rose{background:linear-gradient(135deg,#6d1039,#ff7ab6);box-shadow:0 0 16px rgba(255,122,182,.6)}
.b-jerusalem{background:linear-gradient(135deg,#ffdf8a,#ffd700,#fff3b0);color:#3a2400;font-weight:700;box-shadow:0 0 22px rgba(255,215,0,.85)}
.b-jerusalem:after{content:"👑";position:absolute;top:-18px;right:-6px;font-size:20px}
.msg img,.msg video{max-width:240px;border-radius:16px;display:block;border:1px solid rgba(245,196,81,.4)}
.msg audio{width:220px}
.recalled{color:#9fb0e8;font-size:13px;font-style:italic}
.composer{position:fixed;left:0;right:0;bottom:0;background:linear-gradient(180deg,rgba(16,28,72,.97),rgba(7,13,38,.99));border-top:1px solid rgba(245,196,81,.32);padding:10px;z-index:20;box-shadow:0 -8px 26px rgba(0,0,0,.45)}
.composer .row{max-width:520px;margin:0 auto;display:flex;gap:8px;align-items:center}
.composer input{flex:1;min-width:0;padding:13px 16px;border-radius:999px;border:1px solid rgba(160,185,255,.35);background:rgba(4,10,34,.6);color:#fff;font-size:15px;outline:none}
.composer input:focus{border-color:#f5c451}
.iconbtn{width:46px;height:46px;border-radius:50%;background:linear-gradient(160deg,rgba(52,74,160,.85),rgba(20,34,88,.95));border:1px solid rgba(150,175,255,.35);color:#fff;font-size:20px;flex:none}
.iconbtn.plus{border:2px solid #f5c451;box-shadow:0 0 14px rgba(245,196,81,.65);font-weight:800}
.sendbtn{background:linear-gradient(135deg,#ffd76a,#f5a623);color:#2a1c00;font-weight:900;padding:0 21px;height:48px;border-radius:999px;flex:none;font-size:16px;box-shadow:0 6px 20px rgba(245,166,35,.55)}
.progress{height:9px;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden;margin:8px 0}
.progress i{display:block;height:100%;background:linear-gradient(90deg,#ffd76a,#ff7ab6);width:0%}
.post img,.post video{width:100%;border-radius:16px;margin-top:10px;border:1px solid rgba(245,196,81,.35)}
.post .actions{display:flex;gap:16px;margin-top:11px;flex-wrap:wrap}
.post .actions button{background:none;color:#ffd76a;font-size:14px;font-weight:700}
.comment{font-size:14px;margin-top:7px;color:#dbe4ff;line-height:1.55}
.comment b{color:#ffd76a}
.qr{display:block;margin:12px auto;background:#fff;padding:10px;border-radius:16px;width:200px;height:200px;box-shadow:0 0 24px rgba(245,196,81,.5)}
.toast{position:fixed;left:50%;top:18px;transform:translateX(-50%);background:rgba(6,10,32,.94);border:1px solid rgba(245,196,81,.6);color:#fff;padding:11px 18px;border-radius:999px;font-size:14px;z-index:99;display:none;max-width:92vw;text-align:center;box-shadow:0 8px 26px rgba(0,0,0,.5)}
select.field option{color:#111}
.bubgrid{display:grid;grid-template-columns:1fr 1fr;gap:18px 14px}
.bubcard{background:transparent;color:#eaf0ff;text-align:left;padding:6px 2px 2px;border-radius:18px;position:relative}
.bubcard.sel{outline:2px solid #f5c451;background:rgba(245,196,81,.08);box-shadow:0 0 22px rgba(245,196,81,.35)}
.bubprev{position:relative;display:inline-block;padding:13px 18px;border-radius:20px;font-size:15px;font-weight:700;min-width:118px;text-align:center;margin:14px 0 10px}
.bubdeco{position:absolute;top:-24px;right:-6px;font-size:30px;filter:drop-shadow(0 0 10px rgba(255,230,160,.95));pointer-events:none}
.bubname{font-weight:800;font-size:15px}
.bubverse{color:#2ee6c8;font-size:12.5px;line-height:1.55;margin-top:3px}
.bubstate{color:#ffd76a;font-size:12.5px;font-weight:800;margin-top:2px}
.bubnote{color:#a9baf0;font-size:13px;line-height:1.6;margin-bottom:16px}
.bubble .bubdeco{top:-22px;font-size:25px}

</style></head><body>
<div class="toast" id="toast"></div>
<div class="wrap" id="app"><h1>✨ 星聊</h1><div class="sub">星语服务器版 · 正在打开…</div><div class="card"><div class="small">如果一直停在这里，请刷新一次；还不行就换浏览器打开 xingliao.szxfuyin.com</div></div></div>
<input type="file" id="filePick" class="hidden">
<script>
var store={get:function(k){try{return localStorage.getItem(k);}catch(e){return null;}},set:function(k,v){try{localStorage.setItem(k,v);}catch(e){}},remove:function(k){try{localStorage.removeItem(k);}catch(e){}}};
var state={token:store.get('xl_token')||'',me:null,tab:'rooms',room:null,lastMsgId:0,pollTimer:null,recorder:null,recChunks:[],bubble:store.get('xl_bubble')||'star',speak:store.get('xl_speak')==='1',color:store.get('xl_color')||'',call:null,pc:null,callTimer:null,seenIce:{}};
var BUBBLES=[["angel", "👼", "天使守护", "诗篇 91:11 · 他要为你吩咐他的使者", 0, "linear-gradient(135deg,#ffffff,#c9e7ff)", "#274b73", "👼"], ["manger", "🌟", "伯利恒之星", "马太福音 2:2 · 我们看见他的星", 0, "linear-gradient(135deg,#1c2a6b,#4a2a8a)", "#ffe9a8", "🌟"], ["michael", "⚔️", "天使长米迦勒", "但以理书 12:1 · 大君米迦勒站起来", 200, "linear-gradient(135deg,#ffdf8a,#f5a623)", "#2a1c00", "👼"], ["gabriel", "🎺", "加百列报喜", "路加福音 1:28 · 蒙大恩的女子", 180, "linear-gradient(135deg,#ffe3f2,#c9b8ff)", "#4a245e", "👼"], ["ark", "🌈", "挪亚方舟", "创世记 9:13 · 我把虹放在云彩中", 120, "linear-gradient(135deg,#0f4c81,#38b2ac)", "#ffffff", "🌈"], ["tablets", "📜", "摩西十诫", "出埃及记 20:3 · 除了我以外不可有别的神", 150, "linear-gradient(135deg,#5a4632,#a9825a)", "#fff7e0", "📜"], ["dove", "🕊️", "鸽子橄榄枝", "创世记 8:11 · 鸽子叼着橄榄叶子", 90, "linear-gradient(135deg,#134e3e,#2e8b6e)", "#ffffff", "🕊️"], ["jerusalem", "🏙️", "新耶路撒冷", "启示录 21:2 · 圣城从天而降", 220, "linear-gradient(135deg,#ffdf8a,#ffd700,#fff3b0)", "#3a2400", "👑"], ["loaves", "🍞", "五饼二鱼", "约翰福音 6:11 · 耶稣拿起饼来祝谢了", 110, "linear-gradient(135deg,#8a5a2b,#d9a441)", "#fff7e0", "🐟"], ["shepherd", "🐑", "好牧人", "约翰福音 10:11 · 我是好牧人", 100, "linear-gradient(135deg,#1e5c3a,#57b06a)", "#ffffff", "🐑"], ["bush", "🔥", "燃烧荆棘", "出埃及记 3:2 · 荆棘被火烧着却没有烧毁", 160, "linear-gradient(135deg,#7a1600,#ff7b00)", "#ffffff", "🔥"], ["redsea", "🌊", "红海分开", "出埃及记 14:21 · 海水便分开了", 170, "linear-gradient(135deg,#073763,#1f8ac0)", "#ffffff", "🌊"], ["lion", "🦁", "犹大狮子", "启示录 5:5 · 犹大支派中的狮子", 190, "linear-gradient(135deg,#8a4b00,#e8a020)", "#fff7e0", "🦁"], ["tomb", "🌅", "空坟墓", "马太福音 28:6 · 他不在这里已经复活了", 140, "linear-gradient(135deg,#f6c177,#eb6f92)", "#3a1020", "🌅"], ["flame", "🕯️", "圣灵火焰", "使徒行传 2:3 · 有舌头如火焰显现", 150, "linear-gradient(135deg,#5c0a0a,#e33e1f)", "#ffe9a8", "🔥"], ["vine", "🍇", "葡萄藤", "约翰福音 15:5 · 我是葡萄树你们是枝子", 95, "linear-gradient(135deg,#3d145e,#7b2d8b)", "#ffe3f2", "🍇"], ["tree", "🌳", "生命树", "启示录 22:2 · 生命树的叶子医治万民", 130, "linear-gradient(135deg,#0d4d2e,#37a05a)", "#ffffff", "🌳"], ["lamb", "🐑", "神的羔羊", "约翰福音 1:29 · 看哪神的羔羊", 125, "linear-gradient(135deg,#ffffff,#ffe9d6)", "#6b4a2a", "🐑"], ["cross", "✝️", "十字架", "加拉太书 6:14 · 只夸我们主耶稣的十字架", 0, "linear-gradient(135deg,#3a2410,#8a5a2b)", "#ffe9a8", "✝️"], ["crown", "👑", "生命冠冕", "雅各书 1:12 · 必得生命的冠冕", 210, "linear-gradient(135deg,#ffe082,#f5a623)", "#2a1c00", "👑"], ["armor", "🛡️", "全副军装", "以弗所书 6:11 · 要穿戴神所赐的全副军装", 180, "linear-gradient(135deg,#263238,#607d8b)", "#ffffff", "🛡️"], ["harp", "🎵", "大卫竖琴", "诗篇 150:3 · 用角声赞美他", 105, "linear-gradient(135deg,#4a2a6b,#9b5de5)", "#ffffff", "🎵"], ["rainbow", "🌈", "彩虹之约", "创世记 9:16 · 虹必现在云彩中", 85, "linear-gradient(120deg,#ff5f6d,#ffc371,#7CFC9B,#4fc3f7,#b388ff)", "#10142e", "🌈"], ["star", "✨", "星空", "诗篇 19:1 · 诸天述说神的荣耀", 0, "linear-gradient(135deg,#27409e,#4a2a8a)", "#ffffff", "✨"], ["gold", "👑", "金色皇冠", "诗篇 21:3 · 你把金冠冕戴在他头上", 60, "linear-gradient(135deg,#ffdf8a,#f5b93f,#e8930c)", "#2a1c00", "👑"], ["fire", "🔥", "火焰", "希伯来书 12:29 · 我们的神乃是烈火", 70, "linear-gradient(135deg,#7a1600,#ff7b00)", "#ffffff", "🔥"], ["ice", "❄️", "冰霜", "诗篇 147:16 · 他降雪如羊毛", 70, "linear-gradient(135deg,#0b3556,#4fc3f7)", "#ffffff", "❄️"], ["rose", "🌹", "沙仑玫瑰", "雅歌 2:1 · 我是沙仑的玫瑰花", 80, "linear-gradient(135deg,#6d1039,#ff7ab6)", "#ffffff", "🌹"], ["lily", "🌸", "野地百合", "马太福音 6:28 · 野地里的百合花", 75, "linear-gradient(135deg,#fff0f6,#ffb3d9)", "#6d1039", "🌸"], ["olive", "🫒", "橄榄山", "撒迦利亚书 14:4 · 他的脚必站在橄榄山上", 90, "linear-gradient(135deg,#334d1e,#7a9a3a)", "#ffffff", "🫒"], ["jordan", "💧", "约旦河", "约书亚记 3:17 · 祭司在约旦河中站定", 95, "linear-gradient(135deg,#0a3d62,#3c9ad9)", "#ffffff", "💧"], ["manna", "🍯", "吗哪甘甜", "出埃及记 16:31 · 滋味如同搀蜜的薄饼", 85, "linear-gradient(135deg,#c98a1b,#f2c94c)", "#3a2400", "🍯"], ["pillar", "☁️", "云柱火柱", "出埃及记 13:21 · 日间云柱夜间火柱", 165, "linear-gradient(135deg,#37474f,#ff8f00)", "#ffffff", "☁️"], ["trumpet", "📯", "号角响起", "帖撒罗尼迦前书 4:16 · 神的号要吹响", 155, "linear-gradient(135deg,#6a1b4d,#c2185b)", "#ffe3f2", "📯"], ["wings", "🪽", "天使翅膀", "诗篇 91:4 · 他要用自己的翎毛遮蔽你", 145, "linear-gradient(135deg,#e3f2fd,#90caf9)", "#274b73", "🪽"], ["cherub", "😇", "基路伯", "创世记 3:24 · 安设基路伯把守道路", 175, "linear-gradient(135deg,#fff8e1,#ffd54f)", "#5a3a00", "😇"], ["seraph", "🌞", "撒拉弗", "以赛亚书 6:2 · 上面有撒拉弗侍立", 185, "linear-gradient(135deg,#bf360c,#ffab00)", "#ffffff", "🌞"], ["eden", "🌺", "伊甸园", "创世记 2:8 · 耶和华神在东边的伊甸立了一个园子", 135, "linear-gradient(135deg,#14532d,#4ade80)", "#062e16", "🌺"], ["bethlehem", "🏠", "伯利恒马槽", "路加福音 2:7 · 把他放在马槽里", 115, "linear-gradient(135deg,#4e342e,#a1887f)", "#fff7e0", "⭐"], ["galilee", "⛵", "加利利海", "马太福音 4:18 · 耶稣在加利利海边行走", 100, "linear-gradient(135deg,#01579b,#29b6f6)", "#ffffff", "⛵"], ["zion", "⛰️", "锡安山", "诗篇 48:2 · 锡安山居高华美", 120, "linear-gradient(135deg,#3e2723,#8d6e63)", "#ffe9a8", "⛰️"], ["glory", "💫", "荣耀之光", "以赛亚书 60:1 · 耶和华的荣耀发现照耀你", 230, "linear-gradient(135deg,#fff9c4,#ffd700,#ff8f00)", "#3a2400", "💫"]];
function bubbleInfo(id){for(var i=0;i<BUBBLES.length;i++)if(BUBBLES[i][0]===id)return BUBBLES[i];return BUBBLES[0];}
function bubbleStyle(id){var b=bubbleInfo(id);return 'background:'+b[5]+';color:'+b[6]+';box-shadow:0 0 18px rgba(245,196,81,.55),inset 0 1px 0 rgba(255,255,255,.5)';}
function ownedBubbles(){try{return JSON.parse(store.get('xl_bubbles_owned')||'["angel","manger","cross","star"]');}catch(e){return ['angel','manger','cross','star'];}}
function starCoins(){var c=parseInt(store.get('xl_coins')||'260',10);return isNaN(c)?260:c;}

function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function toast(t){var el=document.getElementById('toast');el.textContent=t;el.style.display='block';setTimeout(function(){el.style.display='none';},2600);}
function api(path,opts){
  opts=opts||{};opts.headers=opts.headers||{};
  if(state.token)opts.headers['Authorization']='Bearer '+state.token;
  if(opts.body&&typeof opts.body==='object'&&!(opts.body instanceof Blob)){opts.headers['Content-Type']='application/json';opts.body=JSON.stringify(opts.body);}
  return fetch(path,opts).then(function(r){return r.json().catch(function(){return {ok:false,error:'服务器返回异常'};});})
  .then(function(d){if(!d.ok)throw new Error(d.error||'请求失败');return d;});
}
function nameHtml(name,style,level){
  var cls=style==='gold'?'flash-gold':(style==='ice'?'flash-ice':'flash');
  return '<span class="'+cls+'">'+esc(name)+'</span>'+(level?'<span class="lv">◆LV'+level+'</span>':'');
}
function badgeRow(title,level){
  var green=title?('🌱 '+esc(title)):'🌱 新芽家人 · 初信之光';
  var gold=(title&&title.indexOf('创始人')>=0)?'👑 创始人':'⭐ 星语家人';
  return '<span class="tbadge">'+green+'</span><span class="gbadge">'+gold+'</span>'+(level?'<span class="lv">◆LV'+level+'</span>':'');
}
function avatarHtml(url,name,big){
  if(url)return '<div class="avatar'+(big?' big':'')+'"><img src="'+esc(url)+'"></div>';
  return '<div class="avatar'+(big?' big':'')+'">'+esc((name||'星').charAt(0))+'</div>';
}
function fmtTime(ts){var d=new Date(ts);return (d.getMonth()+1)+'月'+d.getDate()+'日 '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');}
function fmtSize(n){if(n>1073741824)return (n/1073741824).toFixed(2)+'GB';if(n>1048576)return (n/1048576).toFixed(1)+'MB';return Math.round(n/1024)+'KB';}

/* 分片上传：900KB 一片存服务器数据库（免费方案），长视频先压缩，带进度 */
function uploadFile(file,onProgress){
  return api('/api/upload/init',{method:'POST',body:{filename:file.name||'voice.webm',mime:file.type||'application/octet-stream',size:file.size}})
  .then(function(init){
    var partSize=init.part_size||921600;
    var total=Math.max(1,Math.ceil(file.size/partSize));
    var chain=Promise.resolve();
    for(var i=0;i<total;i++){
      (function(idx){
        chain=chain.then(function(){
          var blob=file.slice(idx*partSize,(idx+1)*partSize);
          return api('/api/upload/'+encodeURIComponent(init.upload_id)+'/part/'+(idx+1),{method:'PUT',body:blob})
          .then(function(){if(onProgress)onProgress(Math.round((idx+1)/total*100));});
        });
      })(i);
    }
    return chain.then(function(){
      return api('/api/upload/'+encodeURIComponent(init.upload_id)+'/complete',{method:'POST',body:{}});
    }).then(function(done){
      return {media_key:done.media_key,media_url:done.media_url,mime:file.type,size:file.size};
    });
  });
}

function renderAuth(mode){
  stopPoll();
  var isReg=mode==='register';
  document.getElementById('app').innerHTML=
  '<div class="logo">✦</div><h1>星 聊</h1><div class="sub">消息 · 通讯录 · 发现 · 我 — 图文视频语音、音视频通话、朋友圈、视频号影视</div>'
  +'<div class="card">'
  +(isReg?'<input class="field" id="aName" placeholder="你的名字（闪烁显示）">':'')
  +'<input class="field" id="aEmail" type="email" placeholder="邮箱">'
  +'<input class="field" id="aPass" type="password" placeholder="密码（至少 6 位）">'
  +'<button class="btn" id="aGo">'+(isReg?'注册并进入星聊':'登录星聊')+'</button>'
  +'<div class="small">'+(isReg?'已有账号？<button class="link" id="aSwitch">去登录</button>':'还没有账号？<button class="link" id="aSwitch">邮箱注册</button>')+'</div>'
  +'</div><div class="small">© song / 福音传递爱 · 星语</div>';
  document.getElementById('aSwitch').onclick=function(){renderAuth(isReg?'login':'register');};
  document.getElementById('aGo').onclick=function(){
    var body={email:document.getElementById('aEmail').value,password:document.getElementById('aPass').value};
    if(isReg)body.name=document.getElementById('aName').value;
    api(isReg?'/api/register':'/api/login',{method:'POST',body:body}).then(function(d){
      state.token=d.token;state.me=d.user;store.set('xl_token',d.token);
      toast('欢迎回来，'+d.user.name);renderMain();
    }).catch(function(e){toast(e.message);});
  };
}

function tabsHtml(){
  var tabs=[['rooms','💬','消息'],['friends','👥','通讯录'],['videos','📺','视频号'],['moments','🌟','朋友圈'],['ai','✨','星语'],['me','👑','我']];
  return '<div class="tabs">'+tabs.map(function(t){
    return '<button data-tab="'+t[0]+'" class="'+(state.tab===t[0]?'on':'')+'"><span class="ico">'+t[1]+'</span>'+t[2]+'</button>';
  }).join('')+'</div>';
}
function bindTabs(){
  var btns=document.querySelectorAll('[data-tab]');
  for(var i=0;i<btns.length;i++){btns[i].onclick=function(){state.tab=this.getAttribute('data-tab');state.room=null;stopPoll();renderMain();};}
}

function renderMain(){
  if(!state.me){renderAuth('login');return;}
  if(state.room){renderChat();return;}
  if(state.tab==='rooms')renderRooms();
  else if(state.tab==='moments')renderMoments();
  else if(state.tab==='ai')renderAI();
  else if(state.tab==='friends')renderFriends();
  else if(state.tab==='videos')renderVideos();
  else renderMe();
}

function renderRooms(){
  document.getElementById('app').innerHTML=
  '<div class="topbar"><div class="title">💬 星聊<span class="tsub">'+nameHtml(state.me.name,state.me.name_style,state.me.level)+' · 星语号 '+esc(state.me.xingyu_no)+'</span></div>'
  +'<button class="pill" id="joinBtn">邀请码加入</button>'
  +'<button class="pill" id="newBtn">＋ 建聊天室</button></div>'
  +'<div id="roomList">加载中…</div>'+tabsHtml();
  bindTabs();
  document.getElementById('newBtn').onclick=function(){
    var name=prompt('聊天室名字','星语家人群');if(!name)return;
    api('/api/rooms',{method:'POST',body:{name:name}}).then(function(d){
      toast('建好了，邀请码 '+d.room.invite_code);renderRooms();
    }).catch(function(e){toast(e.message);});
  };
  document.getElementById('joinBtn').onclick=function(){
    var code=prompt('输入邀请码');if(!code)return;
    api('/api/rooms/join',{method:'POST',body:{invite_code:code}}).then(function(){toast('加入成功');renderRooms();})
    .catch(function(e){toast(e.message);});
  };
  api('/api/rooms').then(function(d){
    var el=document.getElementById('roomList');
    if(!d.rooms.length){el.innerHTML='<div class="card">还没有聊天室，点右上角建一个，把邀请码发给家人朋友。</div>';return;}
    el.innerHTML=d.rooms.map(function(r){
      var last=r.last_type==='image'?'[图片]':r.last_type==='video'?'[视频]':r.last_type==='voice'?'[语音]':(r.last_text||'');
      return '<button class="room" data-room="'+r.id+'">'+avatarHtml(null,r.name)
      +'<div class="meta"><div class="nm">'+esc(r.name)+'</div>'
      +'<div class="last">'+r.member_count+' 人 · 邀请码 '+esc(r.invite_code)+(last?' · '+esc(last):'')+'</div></div></button>';
    }).join('');
    var btns=el.querySelectorAll('[data-room]');
    for(var i=0;i<btns.length;i++){btns[i].onclick=function(){
      var id=parseInt(this.getAttribute('data-room'),10);
      state.room=d.rooms.filter(function(r){return r.id===id;})[0];
      state.lastMsgId=0;renderChat();
    };}
  }).catch(function(e){toast(e.message);});
}

function msgHtml(m){
  var me=m.sender_id===state.me.id;
  var who='<div class="who"><span class="tm">'+fmtTime(m.created_at)+'</span>'+badgeRow(m.sender_title,m.sender_level)+nameHtml(m.sender_name,m.sender_style,0)+'</div>';
  var body='';
  if(m.recalled)body='<span class="recalled">'+(me?'你':'对方')+'撤回了一条消息</span>';
  else if(m.type==='image')body='<img src="'+esc(m.media_url)+'" onclick="window.open(this.src)">';
  else if(m.type==='video')body='<video src="'+esc(m.media_url)+'" controls playsinline preload="metadata"></video>';
  else if(m.type==='voice')body='<audio src="'+esc(m.media_url)+'" controls></audio>';
  else if(m.type==='sticker')body='<div class="sticker">'+esc(m.content)+'</div>';
  else if(m.type==='location'){var loc={};try{loc=JSON.parse(m.content);}catch(e){}
    body='<div class="loccard">📍 <b>'+esc(loc.name||'位置共享')+'</b><div class="small" style="text-align:left">'+esc(loc.lat||'')+', '+esc(loc.lng||'')+'</div>'
    +'<a style="color:#f5c451" target="_blank" href="https://www.openstreetmap.org/?mlat='+encodeURIComponent(loc.lat||'')+'&mlon='+encodeURIComponent(loc.lng||'')+'#map=16/'+encodeURIComponent(loc.lat||'')+'/'+encodeURIComponent(loc.lng||'')+'">打开地图</a></div>';}
  else{var bi=bubbleInfo(m.bubble||'angel');body='<span class="bubble b-'+esc(bi[0])+'" style="'+bubbleStyle(bi[0])+(m.color?';color:'+esc(m.color):'')+'"><span class="bubdeco">'+bi[7]+'</span>'+esc(m.content)+'</span>';}
  var ops=m.recalled?'':'<div class="ops"><button class="opbtn" data-op="'+m.id+'">··· 操作</button>'
    +(m.type==='text'?'<button class="speaklbl" data-speak="'+esc(m.content)+'">🔊 语音播报</button>':'')
    +((me)?'<button class="link" data-recall="'+m.id+'">撤回</button>':'')+'</div>';
  var av='<button data-profile="'+m.sender_id+'" style="background:none;padding:0"><span class="avatar mavatar" style="display:flex">'+(m.sender_avatar?'<img src="'+esc(m.sender_avatar)+'">':esc((m.sender_name||'星').charAt(0)))+'</span></button>';
  return '<div class="msg'+(me?' me':'')+'">'+av+'<div class="mbody">'+who+body+ops+'</div></div>';
}

function renderChat(){
  var r=state.room;
  document.getElementById('app').innerHTML=
  '<div class="topbar"><button class="pill gold" id="backBtn">‹ 返回</button>'
  +'<div class="title">'+esc(r.name)+'<span class="tsub">'+(r.member_count||1)+' 位成员 · 星语心愿 · 邀请码 '+esc(r.invite_code)+'</span></div>'
  +'<button class="pill" id="codeBtn">复制邀请码</button><button class="pill" id="membersBtn">成员</button></div>'
  +'<div class="callbar"><button class="ca" id="callAudio">📞 语音通话</button>'
  +'<button class="cv" id="callVideo">🎥 视频通话</button></div>'
  +'<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px"><button class="pill" id="speakBtn">'+(state.speak?'🔊 语音播报开':'🔇 语音播报关')+'</button>'
  +'<input type="color" id="colorPick" value="'+(state.color||'#ffffff')+'" title="彩色文字" style="width:42px;height:34px;border:0;background:none"><span class="small" style="margin:0">彩色文字</span></div>'
  +'<div id="chatLog"></div><div id="upBox"></div><div id="emojiBox"></div><div id="moreBox"></div>'
  +'<div class="composer"><div class="row">'
  +'<button class="iconbtn" id="voiceBtn" title="语音消息">🎤</button>'
  +'<input id="msgInput" placeholder="输入消息…">'
  +'<button class="iconbtn" id="bubbleBtn" title="气泡样式">🫧</button>'
  +'<button class="iconbtn" id="emojiBtn">😊</button>'
  +'<button class="iconbtn plus" id="plusBtn" title="更多功能">＋</button>'
  +'<button class="sendbtn" id="sendBtn">发送</button>'
  +'</div></div>';
  document.getElementById('backBtn').onclick=function(){state.room=null;stopPoll();renderMain();};
  document.getElementById('codeBtn').onclick=function(){
    if(navigator.clipboard)navigator.clipboard.writeText(r.invite_code);
    toast('邀请码已复制：'+r.invite_code);
  };
  document.getElementById('sendBtn').onclick=sendText;
  document.getElementById('msgInput').onkeydown=function(e){if(e.key==='Enter')sendText();};
  document.getElementById('membersBtn').onclick=function(){
    var box=document.getElementById('moreBox');
    box.innerHTML='<div class="panel"><div class="phead"><button class="pill gold" id="memBack">‹ 返回</button>'
    +'<span class="pt">成员</span><span class="ps">邀请码 '+esc(r.invite_code)+'</span>'
    +'<button class="pill red" id="memClose">✕ 关闭</button></div><div id="memList">加载中…</div></div>';
    window.scrollTo(0,document.body.scrollHeight);
    var close=function(){box.innerHTML='';};
    document.getElementById('memBack').onclick=close;
    document.getElementById('memClose').onclick=close;
    api('/api/rooms/'+r.id+'/members').then(function(d){
      var el=document.getElementById('memList');if(!el)return;
      el.innerHTML=d.members.map(function(u){
        return '<div class="room"><button data-profile="'+u.id+'" style="background:none;padding:0">'+avatarHtml(u.avatar_url,u.name)+'</button>'
        +'<div class="meta"><div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">'+badgeRow(u.title,u.level)+nameHtml(u.name,u.name_style,0)+'</div>'
        +'<div class="last">星语号 '+esc(u.xingyu_no)+'</div></div></div>';
      }).join('');
      bindProfiles(el);
    }).catch(function(e){toast(e.message);});
  };
  document.getElementById('plusBtn').onclick=function(){
    var box=document.getElementById('moreBox');
    if(box.innerHTML){box.innerHTML='';return;}
    var colors=['#ffffff','#ff8fa3','#ff7b00','#ffd76a','#37d67a','#2ee6c8','#4fc3f7','#b388ff','#ff7ab6','#e8ecff'];
    box.innerHTML='<div class="panel"><div class="phead"><button class="pill gold" id="moreBack">‹ 返回</button>'
    +'<span class="pt">＋ 更多功能</span><span class="ps">语音/视频通话 · 图片视频 · 位置</span>'
    +'<button class="pill red" id="moreClose">✕ 关闭</button></div>'
    +'<div class="moregrid">'
    +'<button id="mCallAudio"><span class="mi green">📞</span>语音通话</button>'
    +'<button id="mCallVideo"><span class="mi gold">🎥</span>视频通话</button>'
    +'<button id="mMedia"><span class="mi">🖼️</span>图片/视频</button>'
    +'<button id="locBtn"><span class="mi">📍</span>位置共享</button>'
    +'<button id="mStt"><span class="mi">🗣️</span>语音转文字</button>'
    +'<button id="mEmoji"><span class="mi">😊</span>表情包</button>'
    +'</div>'
    +'<div class="colordots"><span class="cl">文字颜色</span>'
    +colors.map(function(c){return '<button data-color="'+c+'" style="background:'+c+'" title="'+c+'"></button>';}).join('')
    +'</div>'
    +'<div class="longtip">📹 十几分钟到 1 小时长视频都能发：大视频分片上传，有进度条，上传时请勿关闭页面。</div></div>';
    window.scrollTo(0,document.body.scrollHeight);
    var close=function(){box.innerHTML='';};
    document.getElementById('moreBack').onclick=close;
    document.getElementById('moreClose').onclick=close;
    document.getElementById('mCallAudio').onclick=function(){close();startCall('audio');};
    document.getElementById('mCallVideo').onclick=function(){close();startCall('video');};
    document.getElementById('mMedia').onclick=function(){
      var pick=document.getElementById('filePick');
      pick.accept='image/*,video/*';pick.value='';
      pick.onchange=function(){if(pick.files[0])sendMedia(pick.files[0]);};
      pick.click();
    };
    document.getElementById('locBtn').onclick=function(){close();sendLocation();};
    document.getElementById('mEmoji').onclick=function(){close();showEmoji(function(e,stk){sendEmoji(e,stk);});};
    document.getElementById('mStt').onclick=function(){
      var SR=window.SpeechRecognition||window.webkitSpeechRecognition;
      if(!SR){toast('这个浏览器不支持语音转文字，用麦克风发语音消息');return;}
      var rec=new SR();rec.lang='zh-CN';
      rec.onresult=function(ev){var t=ev.results[0][0].transcript;var inp=document.getElementById('msgInput');if(inp){inp.value+=t;inp.focus();}};
      rec.onerror=function(){toast('没听清，再试一次');};
      rec.start();toast('请说话，自动转成文字…');
    };
    box.querySelectorAll('[data-color]').forEach(function(b){b.onclick=function(){
      state.color=b.getAttribute('data-color');store.set('xl_color',state.color);
      var cp=document.getElementById('colorPick');if(cp)cp.value=state.color;
      toast('文字颜色已选，发消息就是这个颜色');
    };});
  };
  document.getElementById('bubbleBtn').onclick=function(){
    var box=document.getElementById('moreBox');
    if(box.innerHTML){box.innerHTML='';return;}
    var cur=bubbleInfo(state.bubble),owned=ownedBubbles(),coins=starCoins();
    box.innerHTML='<div class="panel"><div class="phead"><button class="pill gold" id="bubBack">‹ 返回</button>'
    +'<span class="pt">🫧 气泡样式（42 款）</span><span class="ps">当前：'+esc(cur[2])+' · 星币 '+coins+'</span>'
    +'<button class="pill red" id="bubClose">✕ 关闭</button></div>'
    +'<div class="bubnote">圣经人物天使系列在最前，点一款就换上；点上方「‹ 返回」或「✕ 关闭」收起面板</div>'
    +'<div class="bubgrid">'
    +BUBBLES.map(function(b){
      var isCur=state.bubble===b[0],isOwned=owned.indexOf(b[0])>=0||b[4]===0;
      var st=isCur?'· 使用中':(isOwned?'· 已拥有':'· '+b[4]+' 星币解锁');
      return '<button class="bubcard'+(isCur?' sel':'')+'" data-bubble="'+b[0]+'">'
      +'<span class="bubprev" style="'+bubbleStyle(b[0])+'"><span class="bubdeco">'+b[7]+'</span>平安喜乐</span>'
      +'<div class="bubname">'+b[1]+' '+esc(b[2])+'</div>'
      +'<div class="bubverse">'+esc(b[3])+'</div>'
      +'<div class="bubstate">'+st+'</div></button>';
    }).join('')
    +'</div></div>';
    window.scrollTo(0,document.body.scrollHeight);
    var close=function(){box.innerHTML='';};
    document.getElementById('bubBack').onclick=close;
    document.getElementById('bubClose').onclick=close;
    box.querySelectorAll('[data-bubble]').forEach(function(btn){btn.onclick=function(){
      var id=btn.getAttribute('data-bubble'),b=bubbleInfo(id),own=ownedBubbles();
      if(own.indexOf(id)<0&&b[4]>0){
        var c=starCoins();
        if(c<b[4]){toast('星币不够：需要 '+b[4]+'，你有 '+c+'，多聊天发朋友圈赚星币');return;}
        store.set('xl_coins',String(c-b[4]));own.push(id);store.set('xl_bubbles_owned',JSON.stringify(own));
        toast('已解锁 '+b[2]);
      }
      state.bubble=id;store.set('xl_bubble',id);
      api('/api/profile',{method:'POST',body:{bubble:id}}).catch(function(){});
      toast('气泡已换成 '+b[2]+'，发消息看看');close();
    };});
  };
  document.getElementById('voiceBtn').onclick=toggleVoice;
  document.getElementById('emojiBtn').onclick=function(){showEmoji(function(e,stk){sendEmoji(e,stk);});};
  document.getElementById('callAudio').onclick=function(){startCall('audio');};
  document.getElementById('callVideo').onclick=function(){startCall('video');};
  document.getElementById('speakBtn').onclick=function(){state.speak=!state.speak;store.set('xl_speak',state.speak?'1':'0');if(!state.speak&&window.speechSynthesis)speechSynthesis.cancel();renderChat();};
  document.getElementById('colorPick').onchange=function(){state.color=this.value;store.set('xl_color',state.color);toast('文字颜色已选');};
  loadMessages(true);
  stopPoll();
  state.pollTimer=setInterval(function(){loadMessages(false);},3000);
}
function stopPoll(){if(state.pollTimer){clearInterval(state.pollTimer);state.pollTimer=null;}}
function loadMessages(first){
  if(!state.room)return;
  api('/api/rooms/'+state.room.id+'/messages?after='+state.lastMsgId).then(function(d){
    var log=document.getElementById('chatLog');if(!log)return;
    if(first&&!d.messages.length)log.innerHTML='<div class="small">还没有消息，发第一条吧 ✨</div>';
    d.messages.forEach(function(m){
      state.lastMsgId=Math.max(state.lastMsgId,m.id);
      var div=document.createElement('div');div.innerHTML=msgHtml(m);
      log.appendChild(div.firstChild);
    });
    if(state.speak&&!first)d.messages.forEach(function(m){if(m.sender_id!==state.me.id&&m.type==='text'&&window.speechSynthesis){var u=new SpeechSynthesisUtterance(m.sender_name+'说：'+m.content);u.lang='zh-CN';speechSynthesis.speak(u);}});
    bindProfiles(log);
    log.querySelectorAll('[data-speak]').forEach(function(b){b.onclick=function(){
      if(window.speechSynthesis){speechSynthesis.cancel();var u=new SpeechSynthesisUtterance(b.getAttribute('data-speak'));u.lang='zh-CN';speechSynthesis.speak(u);}
    };});
    log.querySelectorAll('[data-op]').forEach(function(b){b.onclick=function(){
      var msgEl=b.closest('.msg');
      var bub=msgEl?msgEl.querySelector('.bubble'):null;
      var media=msgEl?msgEl.querySelector('img,video,audio'):null;
      var box=document.getElementById('moreBox');
      box.innerHTML='<div class="panel"><div class="phead"><button class="pill gold" id="opBack">‹ 返回</button>'
      +'<span class="pt">消息操作</span><span class="ps"></span><button class="pill red" id="opClose">✕ 关闭</button></div>'
      +'<div class="moregrid">'
      +(bub?'<button id="opCopy"><span class="mi">📋</span>复制</button><button id="opSpeak"><span class="mi gold">🔊</span>语音播报</button>':'')
      +(media?'<button id="opDl"><span class="mi">⬇️</span>下载保存</button><button id="opOpen"><span class="mi">🔍</span>打开大图</button>':'')
      +'<button id="opFwd"><span class="mi">↪️</span>转发提示</button>'
      +'</div></div>';
      window.scrollTo(0,document.body.scrollHeight);
      var close=function(){box.innerHTML='';};
      document.getElementById('opBack').onclick=close;
      document.getElementById('opClose').onclick=close;
      var cp=document.getElementById('opCopy');
      if(cp)cp.onclick=function(){if(navigator.clipboard)navigator.clipboard.writeText(bub.textContent);toast('已复制');close();};
      var sp=document.getElementById('opSpeak');
      if(sp)sp.onclick=function(){if(window.speechSynthesis){speechSynthesis.cancel();var u=new SpeechSynthesisUtterance(bub.textContent);u.lang='zh-CN';speechSynthesis.speak(u);}close();};
      var dl=document.getElementById('opDl');
      if(dl)dl.onclick=function(){var a=document.createElement('a');a.href=media.src;a.download='';document.body.appendChild(a);a.click();a.remove();close();};
      var op=document.getElementById('opOpen');
      if(op)op.onclick=function(){window.open(media.src);close();};
      document.getElementById('opFwd').onclick=function(){toast('复制后到其他聊天粘贴转发');close();};
    };});
    var recalls=log.querySelectorAll('[data-recall]');
    for(var i=0;i<recalls.length;i++){recalls[i].onclick=function(){
      var id=this.getAttribute('data-recall');
      api('/api/messages/'+id+'/recall',{method:'POST',body:{}}).then(function(){
        state.lastMsgId=0;document.getElementById('chatLog').innerHTML='';loadMessages(true);
      }).catch(function(e){toast(e.message);});
    };}
    if(d.messages.length)window.scrollTo(0,document.body.scrollHeight);
  }).catch(function(){});
}
function sendText(){
  var input=document.getElementById('msgInput');
  var text=input.value.trim();if(!text)return;
  input.value='';
  api('/api/rooms/'+state.room.id+'/messages',{method:'POST',body:{type:'text',content:text,bubble:state.bubble,color:state.color}})
  .then(function(){loadMessages(false);}).catch(function(e){toast(e.message);});
}
function sendMedia(file){
  var type=file.type.indexOf('video/')===0?'video':'image';
  var box=document.getElementById('upBox');
  box.innerHTML='<div class="card">正在上传 '+esc(file.name)+'（'+fmtSize(file.size)+'）'
  +(file.size>50*1024*1024?'，长视频分片上传中，请勿关页面':'')
  +'<div class="progress"><i id="upBar"></i></div><div class="small" id="upPct">0%</div></div>';
  uploadFile(file,function(pct){
    var bar=document.getElementById('upBar'),txt=document.getElementById('upPct');
    if(bar)bar.style.width=pct+'%';if(txt)txt.textContent=pct+'%';
  }).then(function(up){
    box.innerHTML='';
    return api('/api/rooms/'+state.room.id+'/messages',{method:'POST',body:{
      type:type,media_key:up.media_key,media_mime:up.mime,media_size:up.size,bubble:state.bubble}});
  }).then(function(){toast('发送成功');loadMessages(false);})
  .catch(function(e){box.innerHTML='';toast('上传失败：'+e.message);});
}
function toggleVoice(){
  var btn=document.getElementById('voiceBtn');
  if(state.recorder&&state.recorder.state==='recording'){state.recorder.stop();return;}
  if(!navigator.mediaDevices||!window.MediaRecorder){toast('这个浏览器不支持录音');return;}
  navigator.mediaDevices.getUserMedia({audio:true}).then(function(stream){
    state.recChunks=[];
    var rec=new MediaRecorder(stream);
    state.recorder=rec;
    rec.ondataavailable=function(e){state.recChunks.push(e.data);};
    rec.onstop=function(){
      btn.textContent='🎤';
      stream.getTracks().forEach(function(t){t.stop();});
      var blob=new Blob(state.recChunks,{type:rec.mimeType||'audio/webm'});
      var file=new File([blob],'voice.webm',{type:blob.type});
      toast('语音上传中…');
      uploadFile(file).then(function(up){
        return api('/api/rooms/'+state.room.id+'/messages',{method:'POST',body:{
          type:'voice',media_key:up.media_key,media_mime:up.mime,media_size:up.size,bubble:state.bubble}});
      }).then(function(){loadMessages(false);}).catch(function(e){toast(e.message);});
    };
    rec.start();btn.textContent='⏹️';toast('录音中，再点一次发送');
  }).catch(function(){toast('没拿到麦克风权限');});
}

function renderMoments(){
  document.getElementById('app').innerHTML=
  '<div class="topbar"><div class="title">🌟 朋友圈</div></div>'
  +'<div class="card"><textarea class="field" id="postText" rows="3" placeholder="分享平安喜乐…"></textarea>'
  +'<div id="postUp"></div>'
  +'<div style="display:flex;gap:8px;align-items:center;margin-bottom:8px"><input type="color" id="postColor" value="#ffffff" style="width:42px;height:34px;border:0;background:none"><span class="small" style="margin:0">彩色文字</span><button class="pill" id="postEmoji">😊 表情</button><button class="pill" id="postVoice">🎤 语音动态</button></div>'
  +'<div style="display:flex;gap:8px"><button class="btn btn2" id="postMedia" style="flex:1">🖼️ 图片/视频</button>'
  +'<button class="btn" id="postGo" style="flex:1">发表</button></div></div>'
  +'<div id="postList">加载中…</div>'+tabsHtml();
  bindTabs();
  var pending=null;var pendingVoice=null;
  document.getElementById('postEmoji').onclick=function(){showEmoji(function(e){var t=document.getElementById('postText');t.value+=e;});};
  document.getElementById('postVoice').onclick=function(){recordVoice(function(up){pendingVoice=up;toast('语音已录好，点发表');});};
  document.getElementById('postMedia').onclick=function(){
    var pick=document.getElementById('filePick');
    pick.accept='image/*,video/*';pick.value='';
    pick.onchange=function(){
      var f=pick.files[0];if(!f)return;
      var box=document.getElementById('postUp');
      box.innerHTML='<div class="progress"><i id="pBar"></i></div><div class="small" id="pPct">上传中 0%</div>';
      uploadFile(f,function(pct){
        var bar=document.getElementById('pBar'),txt=document.getElementById('pPct');
        if(bar)bar.style.width=pct+'%';if(txt)txt.textContent='上传中 '+pct+'%';
      }).then(function(up){
        pending={media_key:up.media_key,media_mime:up.mime,
          media_type:f.type.indexOf('video/')===0?'video':'image'};
        box.innerHTML='<div class="small">✅ '+esc(f.name)+' 已上传，点发表</div>';
      }).catch(function(e){toast('上传失败：'+e.message);});
    };
    pick.click();
  };
  document.getElementById('postGo').onclick=function(){
    var body={content:document.getElementById('postText').value,color:document.getElementById('postColor').value};
    if(pendingVoice)body.voice_key=pendingVoice.media_key;
    if(pending){body.media_key=pending.media_key;body.media_type=pending.media_type;body.media_mime=pending.media_mime;}
    api('/api/posts',{method:'POST',body:body}).then(function(){toast('发表成功');renderMoments();})
    .catch(function(e){toast(e.message);});
  };
  api('/api/posts').then(function(d){
    var el=document.getElementById('postList');
    if(!d.posts.length){el.innerHTML='<div class="card">还没有动态，发第一条吧 🌟</div>';return;}
    el.innerHTML=d.posts.map(function(p){
      var media='';
      if(p.media_url&&p.media_type==='image')media='<img src="'+esc(p.media_url)+'">';
      if(p.media_url&&p.media_type==='video')media='<video src="'+esc(p.media_url)+'" controls playsinline preload="metadata"></video>';
      var comments=p.comments.map(function(c){
        return '<div class="comment"><b>'+esc(c.author_name)+'：</b><span'+(c.color?' style="color:'+esc(c.color)+'"':'')+'>'+esc(c.content)+'</span>'+(c.voice_key?'<audio src="/media/'+esc(c.voice_key)+'" controls style="width:180px;vertical-align:middle"></audio>':'')+(c.media_key&&c.media_type==='image'?'<img src="/media/'+esc(c.media_key)+'" style="max-width:160px;border-radius:10px;display:block">':'')+(c.media_key&&c.media_type==='video'?'<video src="/media/'+esc(c.media_key)+'" controls style="max-width:220px;border-radius:10px;display:block"></video>':'')+'</div>';
      }).join('');
      return '<div class="card post"><div style="display:flex;gap:10px;align-items:center">'
      +'<button data-profile="'+p.user_id+'" style="background:none;padding:0">'+avatarHtml(p.author_avatar,p.author_name)+'</button>'
      +'<div><div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">'+badgeRow(p.author_title,p.author_level)+nameHtml(p.author_name,p.author_style,0)+'</div>'
      +'<div class="small" style="text-align:left;margin:0">'+fmtTime(p.created_at)+'</div></div></div>'
      +(p.content?'<div style="margin-top:10px;line-height:1.6'+(p.color?';color:'+esc(p.color):'')+'">'+esc(p.content)+'</div>':'')
      +(p.voice_url?'<audio src="'+esc(p.voice_url)+'" controls style="width:100%;margin-top:8px"></audio>':'')
      +media
      +'<div class="actions"><button data-like="'+p.id+'">'+(p.liked_by_me?'❤️':'🤍')+' '+p.like_count+'</button>'
      +'<button data-comment="'+p.id+'">💬 评论</button><button data-cmedia="'+p.id+'">🖼️ 评论图/视频</button><button data-cvoice="'+p.id+'">🎤 评论语音</button></div>'+comments+'</div>';
    }).join('');
    var likes=el.querySelectorAll('[data-like]');
    for(var i=0;i<likes.length;i++){likes[i].onclick=function(){
      api('/api/posts/'+this.getAttribute('data-like')+'/like',{method:'POST',body:{}})
      .then(renderMoments).catch(function(e){toast(e.message);});
    };}
    bindProfiles(el);
    el.querySelectorAll('[data-cmedia]').forEach(function(b){b.onclick=function(){
      var pid=b.getAttribute('data-cmedia');var pick=document.getElementById('filePick');
      pick.accept='image/*,video/*';pick.value='';
      pick.onchange=function(){var f=pick.files[0];if(!f)return;toast('评论媒体上传中…');
        uploadFile(f).then(function(up){return api('/api/posts/'+pid+'/comments',{method:'POST',body:{content:'',media_key:up.media_key,media_type:f.type.indexOf('video/')===0?'video':'image'}});})
        .then(renderMoments).catch(function(e){toast(e.message);});};pick.click();};});
    el.querySelectorAll('[data-cvoice]').forEach(function(b){b.onclick=function(){
      var pid=b.getAttribute('data-cvoice');
      recordVoice(function(up){api('/api/posts/'+pid+'/comments',{method:'POST',body:{content:'',voice_key:up.media_key}})
        .then(renderMoments).catch(function(e){toast(e.message);});});};});
    var commentsBtns=el.querySelectorAll('[data-comment]');
    for(var j=0;j<commentsBtns.length;j++){commentsBtns[j].onclick=function(){
      var text=prompt('写评论');if(!text)return;
      api('/api/posts/'+this.getAttribute('data-comment')+'/comments',{method:'POST',body:{content:text}})
      .then(renderMoments).catch(function(e){toast(e.message);});
    };}
  }).catch(function(e){toast(e.message);});
}

function recordVoice(cb){
  if(!navigator.mediaDevices||!window.MediaRecorder){toast('浏览器不支持录音');return;}
  if(state.recorder&&state.recorder.state==='recording'){state.recorder.stop();return;}
  navigator.mediaDevices.getUserMedia({audio:true}).then(function(stream){
    var chunks=[];var rec=new MediaRecorder(stream);state.recorder=rec;
    rec.ondataavailable=function(e){chunks.push(e.data);};
    rec.onstop=function(){stream.getTracks().forEach(function(t){t.stop();});
      var blob=new Blob(chunks,{type:rec.mimeType||'audio/webm'});
      uploadFile(new File([blob],'voice.webm',{type:blob.type})).then(cb).catch(function(e){toast(e.message);});};
    rec.start();toast('录音中，再点一次语音按钮发送');
  }).catch(function(){toast('没拿到麦克风权限');});
}
function renderFriends(){
  document.getElementById('app').innerHTML=
  '<div class="topbar"><div class="title">👥 通讯录</div></div>'
  +'<div class="card"><div style="font-weight:700;margin-bottom:8px">加好友（星语号 / 邮箱 / 名字）</div>'
  +'<input class="field" id="searchQ" placeholder="例如 XL10001">'
  +'<button class="btn" id="searchGo">搜索</button><div id="searchOut"></div></div>'
  +'<div class="card"><div style="font-weight:700">我的二维码</div>'
  +'<img class="qr" alt="我的二维码" src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&data='
  +encodeURIComponent('xingliao:add:'+state.me.xingyu_no)+'">'
  +'<div class="small">星语号 '+esc(state.me.xingyu_no)+' · 朋友扫码或输星语号加你</div>'
  +'<button class="btn btn2" id="scanBtn" style="margin-top:10px">📷 扫一扫加好友</button></div>'
  +'<div id="friendList">加载中…</div>'+tabsHtml();
  bindTabs();
  document.getElementById('searchGo').onclick=function(){
    var q=document.getElementById('searchQ').value.trim();if(!q)return;
    api('/api/users/search?q='+encodeURIComponent(q)).then(function(d){
      var out=document.getElementById('searchOut');
      if(!d.users.length){out.innerHTML='<div class="small">没找到这个人</div>';return;}
      out.innerHTML=d.users.map(function(u){
        return '<div style="display:flex;gap:10px;align-items:center;margin-top:10px">'
        +avatarHtml(u.avatar_url,u.name)
        +'<div style="flex:1">'+nameHtml(u.name,u.name_style,u.level)
        +'<div class="small" style="text-align:left;margin:0">星语号 '+esc(u.xingyu_no)+'</div></div>'
        +'<button class="pill" data-add="'+u.id+'">加好友</button></div>';
      }).join('');
      var btns=out.querySelectorAll('[data-add]');
      for(var i=0;i<btns.length;i++){btns[i].onclick=function(){
        api('/api/friends',{method:'POST',body:{friend_id:parseInt(this.getAttribute('data-add'),10)}})
        .then(function(){toast('已加为好友');renderFriends();}).catch(function(e){toast(e.message);});
      };}
    }).catch(function(e){toast(e.message);});
  };
  document.getElementById('scanBtn').onclick=scanQr;
  api('/api/friends').then(function(d){
    var el=document.getElementById('friendList');
    if(!d.friends.length){el.innerHTML='<div class="card">还没有好友，用星语号或二维码加家人朋友。</div>';return;}
    el.innerHTML=d.friends.map(function(u){
      return '<div class="room"><button data-profile="'+u.id+'" style="background:none;padding:0">'+avatarHtml(u.avatar_url,u.name)+'</button>'
      +'<div class="meta"><div class="nm">'+nameHtml(u.name,u.name_style,u.level)+'</div>'
      +'<div class="last">星语号 '+esc(u.xingyu_no)+(u.bio?' · '+esc(u.bio):'')+'</div></div><button class="pill" data-dm="'+u.id+'">发消息</button></div>';
    }).join('');
    bindProfiles(el);
    el.querySelectorAll('[data-dm]').forEach(function(b){b.onclick=function(){
      api('/api/dm',{method:'POST',body:{friend_id:parseInt(b.getAttribute('data-dm'),10)}})
      .then(function(dd){state.room=dd.room;state.lastMsgId=0;renderChat();}).catch(function(e){toast(e.message);});};});
  }).catch(function(e){toast(e.message);});
}
function scanQr(){
  if(!window.BarcodeDetector||!navigator.mediaDevices){
    var no=prompt('这个浏览器不支持扫码，手动输入对方星语号');
    if(no)addByNo(no);
    return;
  }
  navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}}).then(function(stream){
    var video=document.createElement('video');
    video.srcObject=stream;video.setAttribute('playsinline','');
    video.style.cssText='position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:50;background:#000';
    document.body.appendChild(video);video.play();
    var detector=new BarcodeDetector({formats:['qr_code']});
    var timer=setInterval(function(){
      detector.detect(video).then(function(codes){
        if(codes.length){
          clearInterval(timer);
          stream.getTracks().forEach(function(t){t.stop();});
          video.remove();
          var raw=codes[0].rawValue||'';
          var m=/XL\d+/i.exec(raw);
          if(m)addByNo(m[0].toUpperCase());else toast('二维码里没有星语号');
        }
      }).catch(function(){});
    },500);
    video.onclick=function(){clearInterval(timer);stream.getTracks().forEach(function(t){t.stop();});video.remove();};
    toast('对准二维码，点屏幕取消');
  }).catch(function(){toast('没拿到摄像头权限');});
}
function addByNo(no){
  api('/api/friends',{method:'POST',body:{xingyu_no:no}})
  .then(function(){toast('已加为好友');renderFriends();}).catch(function(e){toast(e.message);});
}

function renderMe(){
  api('/api/me').then(function(d){
    state.me=d.user;var u=d.user;
    var badges=(u.badges||[]).map(function(b){
      return '<span class="badge'+(b.lit?'':' dim')+'">'+b.icon+' '+esc(b.name)+'</span>';
    }).join('');
    var bubbleOpts=BUBBLES.map(function(b){
      return '<option value="'+b[0]+'"'+(state.bubble===b[0]?' selected':'')+'>'+b[1]+' '+b[2]+'</option>';
    }).join('');
    document.getElementById('app').innerHTML=
    '<div class="topbar"><div class="title">👑 我</div></div>'
    +coverHtml(u)
    +'<div class="card" style="text-align:center;margin-top:-52px;position:relative">'+avatarHtml(u.avatar_url,u.name,true)
    +'<div style="font-size:24px;margin-top:10px">'+nameHtml(u.name,u.name_style,u.level)+'</div>'
    +'<div class="small">星语号 '+esc(u.xingyu_no)+' · 经验 '+u.xp+'</div>'
    +'<div style="margin-top:8px">'+badges+'</div>'
    +'<div class="small">动态 '+(u.stats?u.stats.posts:0)+' · 消息 '+(u.stats?u.stats.messages:0)+' · 粉丝 '+(u.stats?u.stats.followers:0)+'</div></div>'
    +'<div class="card"><div style="font-weight:700;margin-bottom:10px">编辑资料</div>'
    +'<input class="field" id="pName" value="'+esc(u.name)+'" placeholder="名字">'
    +'<input class="field" id="pBio" value="'+esc(u.bio)+'" placeholder="个人介绍">'
    +'<select class="field" id="pStyle">'
    +'<option value="rainbow"'+(u.name_style==='rainbow'?' selected':'')+'>🌈 七彩流光名字</option>'
    +'<option value="gold"'+(u.name_style==='gold'?' selected':'')+'>👑 金色霸气名字</option>'
    +'<option value="ice"'+(u.name_style==='ice'?' selected':'')+'>❄️ 冰蓝流光名字</option></select>'
    +'<select class="field" id="pBubble">'+bubbleOpts+'</select>'
    +'<input class="field" id="pGender" value="'+esc(u.gender||'')+'" placeholder="性别">'
    +'<input class="field" id="pBirthday" type="date" value="'+esc(u.birthday||'')+'">'
    +'<input class="field" id="pCity" value="'+esc(u.city||'')+'" placeholder="城市（年月日生日自动算年龄星座）">'
    +'<input class="field" id="pRegion" value="'+esc(u.region||'')+'" placeholder="地区">'
    +'<input class="field" id="pVehicle" value="'+esc(u.vehicle||'')+'" placeholder="座驾（如 🚀 星舰 / 🐎 天马）">'
    +'<input class="field" id="pTitle" value="'+esc(u.title||'')+'" placeholder="称号（如 创始人 / 牧者）">'
    +'<button class="btn btn2" id="avatarBtn">🖼️ 上传头像/动态头像</button>'
    +'<button class="btn btn2" id="coverBtn" style="margin-top:8px">🌌 上传背景墙图片/视频</button>'
    +'<button class="btn" id="saveBtn" style="margin-top:10px">保存</button></div>'
    +'<button class="btn btn2" id="logoutBtn">退出登录</button>'
    +'<div class="small" style="margin-top:14px">© song / 福音传递爱 · 星语</div>'+tabsHtml();
    bindTabs();
    var avatarKey=null;var coverKey=null,coverType=null;
    document.getElementById('avatarBtn').onclick=function(){
      var pick=document.getElementById('filePick');
      pick.accept='image/*,video/*';pick.value='';
      pick.onchange=function(){
        if(!pick.files[0])return;
        toast('头像上传中…');
        uploadFile(pick.files[0]).then(function(up){avatarKey=up.media_key;toast('头像已上传，点保存');})
        .catch(function(e){toast(e.message);});
      };
      pick.click();
    };
    document.getElementById('coverBtn').onclick=function(){
      var pick=document.getElementById('filePick');pick.accept='image/*,video/*';pick.value='';
      pick.onchange=function(){if(!pick.files[0])return;var f=pick.files[0];toast('背景墙上传中…');
        uploadFile(f).then(function(up){coverKey=up.media_key;coverType=f.type.indexOf('video/')===0?'video':'image';toast('背景墙已上传，点保存');})
        .catch(function(e){toast(e.message);});};pick.click();};
    document.getElementById('saveBtn').onclick=function(){
      state.bubble=document.getElementById('pBubble').value;
      store.set('xl_bubble',state.bubble);
      var body={name:document.getElementById('pName').value,bio:document.getElementById('pBio').value,
        name_style:document.getElementById('pStyle').value,bubble:state.bubble,gender:document.getElementById('pGender').value,birthday:document.getElementById('pBirthday').value,city:document.getElementById('pCity').value,region:document.getElementById('pRegion').value,vehicle:document.getElementById('pVehicle').value,title:document.getElementById('pTitle').value};
      if(avatarKey)body.avatar_key=avatarKey;
      if(coverKey){body.cover_key=coverKey;body.cover_type=coverType;}
      api('/api/profile',{method:'POST',body:body}).then(function(dd){
        state.me=dd.user;toast('保存成功');renderMe();
      }).catch(function(e){toast(e.message);});
    };
    document.getElementById('logoutBtn').onclick=function(){
      state.token='';state.me=null;store.remove('xl_token');renderAuth('login');
    };
  }).catch(function(e){toast(e.message);renderAuth('login');});
}

/* 星语智能助手：走星语服务器免费模型，用户填自己的 OpenRouter Key */
var AI_MODELS=['google/gemma-4-31b-it:free','google/gemma-4-26b-a4b-it:free','meta/muse-ember-1.1:free'];
var aiHistory=[];
function renderAI(){
  var key=store.get('xl_or_key')||'';
  document.getElementById('app').innerHTML=
  '<div class="topbar"><div class="title">✨ 星语智能助手</div></div>'
  +'<div class="card"><div style="font-weight:700;margin-bottom:8px">免费大模型聊天</div>'
  +'<div class="small" style="text-align:left;margin:0 0 10px">星语走免费模型，限流自动换下一个。需要你自己的免费 OpenRouter Key，'
  +'只存在你手机浏览器里，不上传服务器。没有 Key 就不能聊天，这是实话；去 openrouter.ai 免费注册就能领。</div>'
  +'<input class="field" id="aiKey" type="password" placeholder="粘贴你的 OpenRouter Key" value="'+esc(key)+'">'
  +'<button class="btn btn2" id="aiKeySave">'+(key?'已填 Key ✓ 点这里更新':'保存 Key')+'</button></div>'
  +'<div id="aiLog"></div>'
  +'<div class="composer"><div class="row"><input id="aiInput" placeholder="问星语…">'
  +'<button class="sendbtn" id="aiSend">发送</button></div></div>'+tabsHtml();
  bindTabs();
  var log=document.getElementById('aiLog');
  function bubble(who,text){
    var d=document.createElement('div');
    d.className='msg'+(who==='me'?' me':'');
    d.style.marginBottom='12px';
    d.innerHTML='<div class="who">'+(who==='me'?nameHtml(state.me.name,state.me.name_style,0):'<span class="flash">✨ 星语</span>')+'</div>'
      +'<div class="bubble" style="'+bubbleStyle(who==='me'?state.bubble:'star')+'">'+esc(text).replace(/\\n/g,'<br>')+'</div>';
    log.appendChild(d);window.scrollTo(0,document.body.scrollHeight);
    return d;
  }
  if(!aiHistory.length)bubble('ai','你好，我是星语 ✨ 填好上面的免费 Key 就能跟我聊天，问圣经、写文案、想点子都行。');
  else aiHistory.forEach(function(m){bubble(m.role==='user'?'me':'ai',m.content);});
  document.getElementById('aiKeySave').onclick=function(){
    var v=document.getElementById('aiKey').value.trim();
    if(!v){toast('先粘贴 Key');return;}
    store.set('xl_or_key',v);toast('Key 已保存到本机');renderAI();
  };
  function send(){
    var input=document.getElementById('aiInput');
    var text=input.value.trim();if(!text)return;
    var k=store.get('xl_or_key')||'';
    if(!k){toast('还没填 Key，填了才能聊');return;}
    input.value='';bubble('me',text);
    aiHistory.push({role:'user',content:text});
    var wait=bubble('ai','星语思考中…');
    var msgs=[{role:'system',content:'你是星语，song 的个人智能助手，福音传递爱。用中文简洁友好回答。'}].concat(aiHistory.slice(-12));
    function attempt(i){
      if(i>=AI_MODELS.length){wait.querySelector('.bubble').textContent='免费模型都限流了，等一会儿再试。';return;}
      fetch('https://xingyu-api.szxfuyin.com/api/chat',{method:'POST',
        headers:{'Content-Type':'application/json','Authorization':'Bearer '+k},
        body:JSON.stringify({model:AI_MODELS[i],messages:msgs})})
      .then(function(r){return r.json().then(function(d){return {status:r.status,d:d};});})
      .then(function(res){
        var c=res.d&&res.d.choices&&res.d.choices[0]&&res.d.choices[0].message&&res.d.choices[0].message.content;
        if(c){wait.querySelector('.bubble').innerHTML=esc(c).replace(/\\n/g,'<br>');
          aiHistory.push({role:'assistant',content:c});window.scrollTo(0,document.body.scrollHeight);}
        else if(res.status===401){wait.querySelector('.bubble').textContent='Key 不对，检查一下重新粘贴。';}
        else attempt(i+1);
      }).catch(function(){attempt(i+1);});
    }
    attempt(0);
  }
  document.getElementById('aiSend').onclick=send;
  document.getElementById('aiInput').onkeydown=function(e){if(e.key==='Enter')send();};
}



/* ===== 全量扩展：表情/定位/主页/视频号/通话 ===== */
var EMOJIS=['😀','😂','🥰','😍','🙏','👍','❤️','🔥','⭐','🌈','🕊️','👑','🎉','😭','😴','🤔','👏','💪','🌹','🍎'];
var STICKERS=['🪽','👼','🕊️','🌈','⭐','👑','🔥','💎','⛵','🏙️'];
function showEmoji(cb){
  var box=document.getElementById('emojiBox')||document.getElementById('postUp');
  if(!box)return;
  box.innerHTML='<div class="panel"><div class="phead"><span class="pt">😊 表情包</span><span class="ps">动态贴纸点发送</span></div><div class="small" style="text-align:left">表情</div>'
  +EMOJIS.map(function(e){return '<button class="emoji" data-e="'+e+'">'+e+'</button>';}).join('')
  +'<div class="small" style="text-align:left">动态贴纸（点发送大贴纸）</div>'
  +STICKERS.map(function(e){return '<button class="emoji" data-s="'+e+'">'+e+'</button>';}).join('')
  +'<div style="margin-top:10px"><button class="pill gold" id="emojiBack">‹ 返回</button> <button class="pill red" id="emojiClose">✕ 关闭</button></div></div>';
  box.querySelectorAll('[data-e]').forEach(function(b){b.onclick=function(){cb(b.getAttribute('data-e'),false);};});
  box.querySelectorAll('[data-s]').forEach(function(b){b.onclick=function(){cb(b.getAttribute('data-s'),true);box.innerHTML='';};});
  document.getElementById('emojiClose').onclick=function(){box.innerHTML='';};
  var eb=document.getElementById('emojiBack');if(eb)eb.onclick=function(){box.innerHTML='';};
}
function sendEmoji(e,sticker){
  if(sticker){api('/api/rooms/'+state.room.id+'/messages',{method:'POST',body:{type:'sticker',content:e,bubble:state.bubble}})
    .then(function(){loadMessages(false);}).catch(function(err){toast(err.message);});return;}
  var input=document.getElementById('msgInput');if(input){input.value+=e;input.focus();}
}
function sendLocation(){
  if(!navigator.geolocation){toast('浏览器不支持定位');return;}
  toast('定位中…');
  navigator.geolocation.getCurrentPosition(function(pos){
    var loc={name:'我的位置',lat:pos.coords.latitude.toFixed(6),lng:pos.coords.longitude.toFixed(6)};
    api('/api/rooms/'+state.room.id+'/messages',{method:'POST',body:{type:'location',content:JSON.stringify(loc),bubble:state.bubble}})
    .then(function(){toast('位置已共享');loadMessages(false);}).catch(function(e){toast(e.message);});
  },function(){toast('没拿到定位权限');},{timeout:10000});
}
function bindProfiles(root){
  (root||document).querySelectorAll('[data-profile]').forEach(function(b){
    b.onclick=function(){renderProfile(parseInt(b.getAttribute('data-profile'),10));};
  });
}
function coverHtml(u){
  if(u.cover_url&&u.cover_type==='video')return '<div class="cover"><video src="'+esc(u.cover_url)+'" autoplay muted loop playsinline></video></div>';
  if(u.cover_url)return '<div class="cover"><img src="'+esc(u.cover_url)+'"></div>';
  return '<div class="cover"></div>';
}
function renderProfile(uid){
  stopPoll();
  api('/api/users/'+uid).then(function(d){
    var u=d.user;
    var badges=(u.badges||[]).map(function(b){return '<span class="badge'+(b.lit?'':' dim')+'">'+b.icon+' '+esc(b.name)+'</span>';}).join('');
    var member=u.level>=10?'👑 荣耀会员':u.level>=5?'💎 钻石会员':u.level>=3?'⭐ 星光会员':'🌱 普通会员';
    document.getElementById('app').innerHTML=
    '<div class="topbar"><button class="pill gold" id="pBack">‹ 返回</button><div class="title">个人主页</div></div>'
    +coverHtml(u)
    +'<div class="card" style="text-align:center;margin-top:-52px;position:relative">'+avatarHtml(u.avatar_url,u.name,true)
    +'<div style="font-size:24px;margin-top:8px">'+nameHtml(u.name,u.name_style,u.level)+'</div>'
    +'<div class="small">星语号 '+esc(u.xingyu_no)+' · '+member+(u.title?' · '+esc(u.title):'')+'</div>'
    +(u.bio?'<div style="margin-top:8px">'+esc(u.bio)+'</div>':'')
    +'<div class="small">'+[u.gender,u.birthday,(u.age!=null?u.age+'岁':''),u.zodiac,u.city,u.region].filter(Boolean).map(esc).join(' · ')+'</div>'
    +(u.vehicle?'<div style="font-size:22px;margin-top:6px">'+esc(u.vehicle)+' 座驾</div>':'')
    +'<div style="margin-top:8px">'+badges+'</div>'
    +'<div class="small">动态 '+(u.stats?u.stats.posts:0)+' · 消息 '+(u.stats?u.stats.messages:0)+' · 粉丝 '+(u.stats?u.stats.followers:0)+'</div>'
    +(uid!==state.me.id?'<div style="display:flex;gap:8px;margin-top:12px"><button class="btn" id="pDm" style="flex:1">💬 发消息</button><button class="btn btn2" id="pAdd" style="flex:1">加好友</button></div>':'')
    +'</div>'+tabsHtml();
    bindTabs();
    document.getElementById('pBack').onclick=function(){renderMain();};
    if(uid!==state.me.id){
      document.getElementById('pDm').onclick=function(){
        api('/api/dm',{method:'POST',body:{friend_id:uid}}).then(function(dd){state.room=dd.room;state.lastMsgId=0;renderChat();})
        .catch(function(e){toast(e.message);});
      };
      document.getElementById('pAdd').onclick=function(){
        api('/api/friends',{method:'POST',body:{friend_id:uid}}).then(function(){toast('已加为好友');}).catch(function(e){toast(e.message);});
      };
    }
  }).catch(function(e){toast(e.message);});
}
function renderVideos(){
  var cats=['全部','短视频','电影','电视剧','动漫','短剧','动画电影'];
  var cur=state.videoCat||'全部';
  document.getElementById('app').innerHTML=
  '<div class="topbar"><div class="title">📺 星语视频号</div><button class="pill gold" id="vRefresh">🔄 自动更新</button></div>'
  +'<div class="catrow">'+cats.map(function(c){return '<button class="pill" data-cat="'+c+'" style="'+(c===cur?'background:#f5c451;color:#201600;font-weight:700':'')+'">'+c+'</button>';}).join('')+'</div>'
  +'<div class="card"><input class="field" id="vTitle" placeholder="上传视频标题">'
  +'<select class="field" id="vCat">'+cats.slice(1).map(function(c){return '<option>'+c+'</option>';}).join('')+'</select>'
  +'<div id="vUp"></div><button class="btn" id="vUpload">⬆️ 上传视频到视频号</button>'
  +'<div class="small">影视只接 Archive.org 合法公开馆藏 + 用户上传，不接盗版链接；自动更新公开片源。</div></div>'
  +'<div id="videoList">加载中…</div>'+tabsHtml();
  bindTabs();
  document.querySelectorAll('[data-cat]').forEach(function(b){b.onclick=function(){state.videoCat=b.getAttribute('data-cat');renderVideos();};});
  document.getElementById('vRefresh').onclick=function(){toast('更新公开片源中…');
    api('/api/videos/refresh',{method:'POST',body:{}}).then(function(){toast('已更新');renderVideos();}).catch(function(e){toast(e.message);});};
  document.getElementById('vUpload').onclick=function(){
    var pick=document.getElementById('filePick');pick.accept='video/*';pick.value='';
    pick.onchange=function(){
      var f=pick.files[0];if(!f)return;
      var box=document.getElementById('vUp');
      box.innerHTML='<div class="progress"><i id="vBar"></i></div><div class="small" id="vPct">上传中 0%</div>';
      uploadFile(f,function(pct){var b=document.getElementById('vBar'),t=document.getElementById('vPct');
        if(b)b.style.width=pct+'%';if(t)t.textContent='上传中 '+pct+'%（勿关页面）';})
      .then(function(up){return api('/api/videos',{method:'POST',body:{title:document.getElementById('vTitle').value||f.name,
        category:document.getElementById('vCat').value,media_key:up.media_key,media_mime:up.mime}});})
      .then(function(){toast('视频已发布');renderVideos();}).catch(function(e){toast(e.message);});
    };pick.click();
  };
  api('/api/videos?cat='+encodeURIComponent(cur)).then(function(d){
    var el=document.getElementById('videoList');
    if(!d.videos.length){el.innerHTML='<div class="card">这个分类还没有视频，点自动更新或上传。</div>';return;}
    el.innerHTML=d.videos.map(function(v){
      var player=v.media_url?'<video src="'+esc(v.media_url)+'" controls playsinline preload="metadata"></video>'
        :'<iframe src="'+esc(v.embed_url)+'" allowfullscreen loading="lazy"></iframe>';
      var comments=v.comments.map(function(c){return '<div class="comment"><b>'+esc(c.author_name)+'：</b><span'+(c.color?' style="color:'+esc(c.color)+'"':'')+'>'+esc(c.content)+'</span>'+(c.voice_key?'<audio src="/media/'+esc(c.voice_key)+'" controls style="width:180px;vertical-align:middle"></audio>':'')+(c.media_key&&c.media_type==='image'?'<img src="/media/'+esc(c.media_key)+'" style="max-width:160px;border-radius:10px;display:block">':'')+(c.media_key&&c.media_type==='video'?'<video src="/media/'+esc(c.media_key)+'" controls style="max-width:220px;border-radius:10px;display:block"></video>':'')+'</div>';}).join('');
      return '<div class="card vid"><div style="font-weight:700">'+esc(v.title)+'</div>'
      +'<div class="small" style="text-align:left;margin:4px 0 8px">'+esc(v.category)+' · '+esc(v.author_name)+' · '+fmtTime(v.created_at)+'</div>'
      +player+'<div class="actions" style="display:flex;gap:16px;margin-top:10px">'
      +'<button data-vlike="'+v.id+'" style="background:none;color:#cdd8ff">'+(v.liked?'❤️':'🤍')+' '+v.like_count+'</button>'
      +'<button data-vcomment="'+v.id+'" style="background:none;color:#cdd8ff">💬 评论</button></div>'+comments+'</div>';
    }).join('');
    el.querySelectorAll('[data-vlike]').forEach(function(b){b.onclick=function(){
      api('/api/videos/'+b.getAttribute('data-vlike')+'/like',{method:'POST',body:{}}).then(renderVideos).catch(function(e){toast(e.message);});};});
    el.querySelectorAll('[data-vcomment]').forEach(function(b){b.onclick=function(){
      var t=prompt('写评论');if(!t)return;
      api('/api/videos/'+b.getAttribute('data-vcomment')+'/comments',{method:'POST',body:{content:t}}).then(renderVideos).catch(function(e){toast(e.message);});};});
  }).catch(function(e){toast(e.message);});
}
/* WebRTC 通话：信令走服务器轮询 */
function callUi(title,kind){
  var old=document.getElementById('callBox');if(old)old.remove();
  var d=document.createElement('div');d.className='callbox';d.id='callBox';
  d.innerHTML='<div style="font-size:24px;font-weight:800">'+esc(title)+'</div>'
  +'<div class="small" id="callState">连接中…</div>'
  +(kind==='video'?'<video id="remoteVideo" autoplay playsinline></video><video id="localVideo" class="local" autoplay muted playsinline></video>':'<audio id="remoteVideo" autoplay></audio>')
  +'<div style="display:flex;gap:12px"><button class="pill" id="callMute">🎤 静音</button>'
  +'<button class="sendbtn" id="callHang" style="background:#e53935;color:#fff">挂断</button></div>';
  document.body.appendChild(d);
  document.getElementById('callHang').onclick=function(){endCall(true);};
  document.getElementById('callMute').onclick=function(){
    if(state.localStream)state.localStream.getAudioTracks().forEach(function(t){t.enabled=!t.enabled;});
    toast('已切换静音');};
}
function endCall(notify){
  if(state.callTimer){clearInterval(state.callTimer);state.callTimer=null;}
  if(state.pc){try{state.pc.close();}catch(e){}state.pc=null;}
  if(state.localStream){state.localStream.getTracks().forEach(function(t){t.stop();});state.localStream=null;}
  if(notify&&state.call)api('/api/calls/'+state.call.id,{method:'POST',body:{status:'ended'}}).catch(function(){});
  state.call=null;state.seenIce={};
  var d=document.getElementById('callBox');if(d)d.remove();
}
function setupPc(callId,kind){
  var pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
  state.pc=pc;state.seenIce={};
  pc.onicecandidate=function(e){if(e.candidate)api('/api/calls/'+callId,{method:'POST',body:{candidate:e.candidate}}).catch(function(){});};
  pc.ontrack=function(e){var v=document.getElementById('remoteVideo');if(v)v.srcObject=e.streams[0];
    var st=document.getElementById('callState');if(st)st.textContent='通话中';};
  return navigator.mediaDevices.getUserMedia({audio:true,video:kind==='video'}).then(function(stream){
    state.localStream=stream;
    stream.getTracks().forEach(function(t){pc.addTrack(t,stream);});
    var lv=document.getElementById('localVideo');if(lv)lv.srcObject=stream;
    return pc;
  });
}
function pollCall(callId,isCaller){
  if(state.callTimer)clearInterval(state.callTimer);
  state.callTimer=setInterval(function(){
    api('/api/calls/'+callId).then(function(d){
      var c=d.call;
      if(c.status==='rejected'||c.status==='ended'){toast(c.status==='rejected'?'对方拒绝了':'通话结束');endCall(false);return;}
      if(isCaller&&c.answer&&state.pc&&!state.pc.currentRemoteDescription){
        state.pc.setRemoteDescription(new RTCSessionDescription(c.answer)).catch(function(){});
        var st=document.getElementById('callState');if(st)st.textContent='对方已接听';
      }
      (c.ice||[]).forEach(function(it){
        if(state.seenIce[it.id])return;state.seenIce[it.id]=1;
        if(state.pc)state.pc.addIceCandidate(new RTCIceCandidate(it.candidate)).catch(function(){});
      });
    }).catch(function(){});
  },2000);
}
function startCall(kind){
  if(!state.room){toast('先进入聊天');return;}
  callUi((kind==='video'?'📹 视频通话':'📞 语音通话')+' · '+state.room.name,kind);
  var pcRef=null;
  setupPc(0,kind).then(function(pc){
    pcRef=pc;return pc.createOffer();
  }).then(function(offer){
    return pcRef.setLocalDescription(offer).then(function(){return offer;});
  }).then(function(offer){
    return api('/api/calls',{method:'POST',body:{room_id:state.room.id,kind:kind,offer:offer}});
  }).then(function(d){
    state.call={id:d.call_id};
    /* 把已收集的 ICE 改发到正式 call */
    pcRef.onicecandidate=function(e){if(e.candidate)api('/api/calls/'+d.call_id,{method:'POST',body:{candidate:e.candidate}}).catch(function(){});};
    var st=document.getElementById('callState');if(st)st.textContent='呼叫中，等对方接听…';
    pollCall(d.call_id,true);
  }).catch(function(e){toast('通话失败：'+e.message);endCall(false);});
}
function acceptCall(c){
  callUi((c.kind==='video'?'📹 视频通话':'📞 语音通话')+' · '+c.caller_name,c.kind);
  state.call={id:c.id};
  setupPc(c.id,c.kind).then(function(pc){
    return pc.setRemoteDescription(new RTCSessionDescription(c.offer)).then(function(){return pc.createAnswer();})
    .then(function(ans){return pc.setLocalDescription(ans).then(function(){return ans;});});
  }).then(function(ans){
    return api('/api/calls/'+c.id,{method:'POST',body:{answer:ans,status:'accepted'}});
  }).then(function(){pollCall(c.id,false);})
  .catch(function(e){toast('接听失败：'+e.message);endCall(true);});
}
function checkIncoming(){
  if(!state.token||state.call)return;
  api('/api/calls/incoming').then(function(d){
    if(!d.call||state.call)return;
    var c=d.call;
    if(confirm(c.caller_name+' 发起'+(c.kind==='video'?'视频':'语音')+'通话，接听吗？'))acceptCall(c);
    else api('/api/calls/'+c.id,{method:'POST',body:{status:'rejected'}}).catch(function(){});
  }).catch(function(){});
}
setInterval(checkIncoming,4000);


/* 启动：有 token 先验证 */
try{
if(state.token){
  api('/api/me').then(function(d){state.me=d.user;renderMain();})
  .catch(function(){state.token='';store.remove('xl_token');renderAuth('login');});
}else{
  renderAuth('login');
}
}catch(e){
  document.getElementById('app').innerHTML='<h1>✨ 星聊</h1><div class="sub">打开时出了点问题</div><div class="card"><div class="small">'+esc(e&&e.message?e.message:String(e))+'</div><button class="btn" onclick="location.reload()">刷新重试</button></div>';
}
</script></body></html>`;
