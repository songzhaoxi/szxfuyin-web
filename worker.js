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
  const bio = String(body.bio || "").slice(0, 120);
  const bubble = String(body.bubble || user.bubble || "star").slice(0, 30);
  const nameStyle = String(body.name_style || user.name_style || "rainbow").slice(0, 30);
  const avatarKey = body.avatar_key ? String(body.avatar_key).slice(0, 300) : user.avatar_key;
  await env.DB.prepare(
    "UPDATE users SET name = ?, bio = ?, bubble = ?, name_style = ?, avatar_key = ? WHERE id = ?"
  ).bind(name, bio, bubble, nameStyle, avatarKey, user.id).run();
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
  out.badges = badgesOf(out.level, counts);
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
    " u.name_style AS sender_style, u.xp AS sender_xp" +
    " FROM messages m JOIN users u ON u.id = m.sender_id" +
    " WHERE m.room_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT 200"
  ).bind(roomId, afterId || 0).all();
  const messages = (rows.results || []).map((m) => ({
    id: m.id, room_id: m.room_id, sender_id: m.sender_id,
    sender_name: m.sender_name, sender_no: m.sender_no,
    sender_avatar: m.sender_avatar ? "/media/" + m.sender_avatar : null,
    sender_style: m.sender_style, sender_level: levelOf(m.sender_xp || 0),
    type: m.type, content: m.recalled ? "" : m.content,
    media_url: (!m.recalled && m.media_key) ? "/media/" + m.media_key : null,
    media_mime: m.media_mime, media_size: m.media_size, duration: m.duration,
    bubble: m.bubble, recalled: !!m.recalled, created_at: m.created_at,
  }));
  return json({ ok: true, messages: messages });
}

async function handleSendMessage(request, env, user, roomId) {
  if (!(await requireMember(env, roomId, user.id))) return err("你不在这个聊天室", 403);
  const body = await readJson(request);
  const type = ["text", "image", "video", "voice"].indexOf(body.type) >= 0 ? body.type : "text";
  const content = String(body.content || "").slice(0, 4000);
  if (type === "text" && !content.trim()) return err("消息不能为空");
  if (type !== "text" && !body.media_key) return err("媒体还没上传完");
  const res = await env.DB.prepare(
    "INSERT INTO messages (room_id, sender_id, type, content, media_key, media_mime, media_size, duration, bubble, created_at)" +
    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    roomId, user.id, type, content,
    body.media_key ? String(body.media_key).slice(0, 300) : null,
    body.media_mime ? String(body.media_mime).slice(0, 100) : null,
    parseInt(body.media_size, 10) || 0,
    parseInt(body.duration, 10) || 0,
    String(body.bubble || user.bubble || "star").slice(0, 30),
    now()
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
    " u.name_style AS author_style, u.xp AS author_xp," +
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
      author_style: p.author_style, author_level: levelOf(p.author_xp || 0),
      content: p.content, media_type: p.media_type,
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
  if (!content.trim() && !body.media_key) return err("写点什么或发张图/视频吧");
  const res = await env.DB.prepare(
    "INSERT INTO posts (user_id, content, media_key, media_type, media_mime, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(
    user.id, content,
    body.media_key ? String(body.media_key).slice(0, 300) : null,
    body.media_type ? String(body.media_type).slice(0, 20) : null,
    body.media_mime ? String(body.media_mime).slice(0, 100) : null,
    now()
  ).run();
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
  if (!content) return err("评论不能为空");
  const res = await env.DB.prepare(
    "INSERT INTO post_comments (post_id, user_id, content, created_at) VALUES (?, ?, ?, ?)"
  ).bind(postId, user.id, content, now()).run();
  await addXp(env, user.id, 2);
  return json({ ok: true, comment_id: res.meta.last_row_id });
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
        out.badges = badgesOf(out.level, counts);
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
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#0a1230;color:#eef2ff;min-height:100vh}
button{font-family:inherit;cursor:pointer;border:none}
input,textarea,select{font-family:inherit}
.wrap{max-width:520px;margin:0 auto;padding:14px 14px 86px}
h1{font-size:26px;text-align:center;margin:18px 0 4px}
.sub{text-align:center;color:#9fb0e8;font-size:13px;margin-bottom:18px}
.card{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:16px;margin-bottom:12px}
.field{width:100%;padding:12px;border-radius:10px;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.25);color:#fff;margin-bottom:10px;font-size:15px}
.btn{display:block;width:100%;padding:13px;border-radius:12px;background:linear-gradient(135deg,#f5c451,#e8930c);color:#201600;font-weight:700;font-size:16px}
.btn2{background:rgba(255,255,255,.1);color:#fff}
.small{font-size:12px;color:#9fb0e8;text-align:center;margin-top:10px}
.link{color:#f5c451;background:none;font-size:13px}
.hidden{display:none!important}
.topbar{display:flex;align-items:center;gap:10px;padding:6px 0 12px}
.topbar .title{font-size:19px;font-weight:700;flex:1}
.pill{background:rgba(255,255,255,.1);color:#fff;padding:8px 12px;border-radius:999px;font-size:13px}
.room{display:flex;gap:12px;align-items:center;width:100%;text-align:left;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:13px;margin-bottom:10px;color:#fff}
.avatar{width:46px;height:46px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:19px;background:linear-gradient(135deg,#f5c451,#ff7ab6);color:#201600;overflow:hidden;position:relative}
.avatar img{width:100%;height:100%;object-fit:cover}
.avatar.big{width:76px;height:76px;font-size:32px;border:3px solid #f5c451;box-shadow:0 0 18px rgba(245,196,81,.8)}
.room .meta{flex:1;min-width:0}
.room .nm{font-weight:700;font-size:16px}
.room .last{color:#9fb0e8;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.tabs{position:fixed;left:0;right:0;bottom:0;background:rgba(10,18,48,.96);border-top:1px solid rgba(255,255,255,.12);display:flex;z-index:20}
.tabs button{flex:1;background:none;color:#9fb0e8;padding:10px 0 12px;font-size:13px}
.tabs button.on{color:#f5c451;font-weight:700}
.tabs .ico{display:block;font-size:21px;margin-bottom:2px}
.flash{background:linear-gradient(90deg,#ff5f6d,#ffc371,#7CFC9B,#4fc3f7,#b388ff,#ff5f6d);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 2.2s linear infinite;font-weight:800}
.flash-gold{background:linear-gradient(90deg,#8a5a00,#ffd700,#fff6c9,#ffd700,#8a5a00);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 1.8s linear infinite;font-weight:800}
.flash-ice{background:linear-gradient(90deg,#4fc3f7,#e1f5fe,#7c4dff,#4fc3f7);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 2.4s linear infinite;font-weight:800}
@keyframes flow{to{background-position:300% 0}}
.lv{display:inline-block;background:linear-gradient(135deg,#ffe082,#f5a623);color:#4a2c00;font-size:11px;font-weight:800;padding:2px 8px;border-radius:999px;margin-left:6px;vertical-align:2px;box-shadow:0 0 8px rgba(245,196,81,.7)}
.badge{display:inline-block;background:rgba(255,255,255,.1);border-radius:999px;padding:3px 9px;font-size:12px;margin:3px 4px 0 0}
.badge.dim{opacity:.35}
#chatLog{display:flex;flex-direction:column;gap:12px;padding-bottom:8px}
.msg{max-width:82%}
.msg.me{align-self:flex-end;text-align:right}
.msg .who{font-size:12px;margin-bottom:4px}
.bubble{display:inline-block;padding:10px 14px;border-radius:18px;font-size:15px;line-height:1.5;text-align:left;word-break:break-word;position:relative}
.b-star{background:linear-gradient(135deg,#1d2b6b,#3a2a7a);border:1px solid #7c8cff;box-shadow:0 0 12px rgba(124,140,255,.55)}
.b-gold{background:linear-gradient(135deg,#8a5a00,#f5c451);color:#2a1c00;box-shadow:0 0 14px rgba(245,196,81,.75)}
.b-rainbow{background:linear-gradient(120deg,#ff5f6d,#ffc371,#7CFC9B,#4fc3f7,#b388ff);background-size:300% 100%;animation:flow 3s linear infinite;color:#10142e;font-weight:600}
.b-angel{background:linear-gradient(135deg,#fdfbfb,#c9e7ff);color:#274b73;border:1px solid #fff;box-shadow:0 0 14px rgba(180,220,255,.9)}
.b-angel:after{content:"🪽";position:absolute;top:-14px;right:-6px;font-size:18px}
.b-ark{background:linear-gradient(135deg,#0f4c81,#38b2ac);border:1px solid #7fe7dc}
.b-ark:after{content:"🌈";position:absolute;top:-14px;right:-6px;font-size:18px}
.b-manger{background:linear-gradient(135deg,#3b2a12,#8a5a00);border:1px solid #ffd700}
.b-manger:after{content:"⭐";position:absolute;top:-14px;right:-6px;font-size:18px}
.b-dove{background:linear-gradient(135deg,#134e3e,#2e8b6e);border:1px solid #9be7c4}
.b-dove:after{content:"🕊️";position:absolute;top:-14px;right:-6px;font-size:18px}
.b-fire{background:linear-gradient(135deg,#7a1600,#ff7b00);box-shadow:0 0 14px rgba(255,123,0,.7)}
.b-ice{background:linear-gradient(135deg,#0b3556,#4fc3f7);box-shadow:0 0 14px rgba(79,195,247,.7)}
.b-rose{background:linear-gradient(135deg,#6d1039,#ff7ab6)}
.b-jerusalem{background:linear-gradient(135deg,#4a2c00,#ffd700,#fff3b0);color:#3a2400;font-weight:600}
.b-jerusalem:after{content:"👑";position:absolute;top:-14px;right:-6px;font-size:18px}
.msg img,.msg video{max-width:240px;border-radius:14px;display:block}
.msg audio{width:220px}
.recalled{color:#9fb0e8;font-size:13px;font-style:italic}
.composer{position:fixed;left:0;right:0;bottom:0;background:rgba(10,18,48,.97);border-top:1px solid rgba(255,255,255,.12);padding:10px;z-index:20}
.composer .row{max-width:520px;margin:0 auto;display:flex;gap:8px;align-items:center}
.composer input{flex:1;padding:12px;border-radius:999px;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.3);color:#fff;font-size:15px}
.iconbtn{width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.1);color:#fff;font-size:19px;flex:none}
.sendbtn{background:linear-gradient(135deg,#f5c451,#e8930c);color:#201600;font-weight:700;padding:0 18px;height:44px;border-radius:999px;flex:none}
.progress{height:8px;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden;margin:8px 0}
.progress i{display:block;height:100%;background:linear-gradient(90deg,#f5c451,#ff7ab6);width:0%}
.post img,.post video{width:100%;border-radius:14px;margin-top:10px}
.post .actions{display:flex;gap:16px;margin-top:10px}
.post .actions button{background:none;color:#cdd8ff;font-size:14px}
.comment{font-size:14px;margin-top:6px;color:#dbe4ff}
.comment b{color:#f5c451}
.qr{display:block;margin:12px auto;background:#fff;padding:10px;border-radius:14px;width:200px;height:200px}
.toast{position:fixed;left:50%;top:18px;transform:translateX(-50%);background:rgba(0,0,0,.85);color:#fff;padding:11px 18px;border-radius:999px;font-size:14px;z-index:99;display:none;max-width:92vw;text-align:center}
select.field option{color:#111}
</style></head><body>
<div class="toast" id="toast"></div>
<div class="wrap" id="app"></div>
<input type="file" id="filePick" class="hidden">
<script>
var state={token:localStorage.getItem('xl_token')||'',me:null,tab:'rooms',room:null,lastMsgId:0,pollTimer:null,recorder:null,recChunks:[],bubble:localStorage.getItem('xl_bubble')||'star'};
var BUBBLES=[['star','✨ 星空'],['gold','👑 金色皇冠'],['rainbow','🌈 彩虹流光'],['angel','🪽 天使守护'],['ark','🌈 挪亚方舟'],['manger','⭐ 伯利恒之星'],['dove','🕊️ 鸽子橄榄枝'],['jerusalem','🏙️ 新耶路撒冷'],['fire','🔥 火焰'],['ice','❄️ 冰霜'],['rose','🌹 玫瑰']];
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
  return '<span class="'+cls+'">'+esc(name)+'</span>'+(level?'<span class="lv">LV'+level+'</span>':'');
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
  '<h1>✨ 星聊</h1><div class="sub">星语服务器版 · 自己的服务器 · 真多人聊天</div>'
  +'<div class="card">'
  +(isReg?'<input class="field" id="aName" placeholder="你的名字（闪烁显示）">':'')
  +'<input class="field" id="aEmail" type="email" placeholder="邮箱">'
  +'<input class="field" id="aPass" type="password" placeholder="密码（至少 6 位）">'
  +'<button class="btn" id="aGo">'+(isReg?'注册并进入':'登录')+'</button>'
  +'<div class="small">'+(isReg?'已有账号？<button class="link" id="aSwitch">去登录</button>':'还没有账号？<button class="link" id="aSwitch">邮箱注册</button>')+'</div>'
  +'</div><div class="small">© song / 福音传递爱 · 星语</div>';
  document.getElementById('aSwitch').onclick=function(){renderAuth(isReg?'login':'register');};
  document.getElementById('aGo').onclick=function(){
    var body={email:document.getElementById('aEmail').value,password:document.getElementById('aPass').value};
    if(isReg)body.name=document.getElementById('aName').value;
    api(isReg?'/api/register':'/api/login',{method:'POST',body:body}).then(function(d){
      state.token=d.token;state.me=d.user;localStorage.setItem('xl_token',d.token);
      toast('欢迎回来，'+d.user.name);renderMain();
    }).catch(function(e){toast(e.message);});
  };
}

function tabsHtml(){
  var tabs=[['rooms','💬','消息'],['moments','🌟','朋友圈'],['ai','✨','星语'],['friends','👥','通讯录'],['me','👑','我']];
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
  else renderMe();
}

function renderRooms(){
  document.getElementById('app').innerHTML=
  '<div class="topbar"><div class="title">💬 星聊</div>'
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
  var who='<div class="who">'+nameHtml(m.sender_name,m.sender_style,m.sender_level)+' <span style="color:#9fb0e8">'+fmtTime(m.created_at)+'</span></div>';
  var body='';
  if(m.recalled)body='<span class="recalled">'+(me?'你':'对方')+'撤回了一条消息</span>';
  else if(m.type==='image')body='<img src="'+esc(m.media_url)+'" onclick="window.open(this.src)">';
  else if(m.type==='video')body='<video src="'+esc(m.media_url)+'" controls playsinline preload="metadata"></video>';
  else if(m.type==='voice')body='<audio src="'+esc(m.media_url)+'" controls></audio>';
  else body='<span class="bubble b-'+esc(m.bubble||'star')+'">'+esc(m.content)+'</span>';
  var recall=(me&&!m.recalled)?' <button class="link" data-recall="'+m.id+'">撤回</button>':'';
  return '<div class="msg'+(me?' me':'')+'">'+who+body+recall+'</div>';
}

function renderChat(){
  var r=state.room;
  document.getElementById('app').innerHTML=
  '<div class="topbar"><button class="pill" id="backBtn">‹ 返回</button>'
  +'<div class="title">'+esc(r.name)+'</div>'
  +'<button class="pill" id="codeBtn">邀请码 '+esc(r.invite_code)+'</button></div>'
  +'<div id="chatLog"></div><div id="upBox"></div>'
  +'<div class="composer"><div class="row">'
  +'<button class="iconbtn" id="voiceBtn" title="语音消息">🎤</button>'
  +'<input id="msgInput" placeholder="输入消息…">'
  +'<button class="iconbtn" id="bubbleBtn" title="气泡样式">🫧</button>'
  +'<button class="iconbtn" id="plusBtn" title="图片/视频">＋</button>'
  +'<button class="sendbtn" id="sendBtn">发送</button>'
  +'</div></div>';
  document.getElementById('backBtn').onclick=function(){state.room=null;stopPoll();renderMain();};
  document.getElementById('codeBtn').onclick=function(){
    if(navigator.clipboard)navigator.clipboard.writeText(r.invite_code);
    toast('邀请码已复制：'+r.invite_code);
  };
  document.getElementById('sendBtn').onclick=sendText;
  document.getElementById('msgInput').onkeydown=function(e){if(e.key==='Enter')sendText();};
  document.getElementById('plusBtn').onclick=function(){
    var pick=document.getElementById('filePick');
    pick.accept='image/*,video/*';pick.value='';
    pick.onchange=function(){if(pick.files[0])sendMedia(pick.files[0]);};
    pick.click();
  };
  document.getElementById('bubbleBtn').onclick=function(){
    var names=BUBBLES.map(function(b,i){return (i+1)+'. '+b[1];}).join('\\n');
    var choice=prompt('选气泡样式，输入编号：\\n'+names,'1');
    var idx=parseInt(choice,10)-1;
    if(BUBBLES[idx]){state.bubble=BUBBLES[idx][0];localStorage.setItem('xl_bubble',state.bubble);toast('气泡已换成 '+BUBBLES[idx][1]);}
  };
  document.getElementById('voiceBtn').onclick=toggleVoice;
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
  api('/api/rooms/'+state.room.id+'/messages',{method:'POST',body:{type:'text',content:text,bubble:state.bubble}})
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
  +'<div style="display:flex;gap:8px"><button class="btn btn2" id="postMedia" style="flex:1">🖼️ 图片/视频</button>'
  +'<button class="btn" id="postGo" style="flex:1">发表</button></div></div>'
  +'<div id="postList">加载中…</div>'+tabsHtml();
  bindTabs();
  var pending=null;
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
    var body={content:document.getElementById('postText').value};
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
        return '<div class="comment"><b>'+esc(c.author_name)+'：</b>'+esc(c.content)+'</div>';
      }).join('');
      return '<div class="card post"><div style="display:flex;gap:10px;align-items:center">'
      +avatarHtml(p.author_avatar,p.author_name)
      +'<div>'+nameHtml(p.author_name,p.author_style,p.author_level)
      +'<div class="small" style="text-align:left;margin:0">'+fmtTime(p.created_at)+'</div></div></div>'
      +(p.content?'<div style="margin-top:10px;line-height:1.6">'+esc(p.content)+'</div>':'')
      +media
      +'<div class="actions"><button data-like="'+p.id+'">'+(p.liked_by_me?'❤️':'🤍')+' '+p.like_count+'</button>'
      +'<button data-comment="'+p.id+'">💬 评论</button></div>'+comments+'</div>';
    }).join('');
    var likes=el.querySelectorAll('[data-like]');
    for(var i=0;i<likes.length;i++){likes[i].onclick=function(){
      api('/api/posts/'+this.getAttribute('data-like')+'/like',{method:'POST',body:{}})
      .then(renderMoments).catch(function(e){toast(e.message);});
    };}
    var commentsBtns=el.querySelectorAll('[data-comment]');
    for(var j=0;j<commentsBtns.length;j++){commentsBtns[j].onclick=function(){
      var text=prompt('写评论');if(!text)return;
      api('/api/posts/'+this.getAttribute('data-comment')+'/comments',{method:'POST',body:{content:text}})
      .then(renderMoments).catch(function(e){toast(e.message);});
    };}
  }).catch(function(e){toast(e.message);});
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
      return '<div class="room">'+avatarHtml(u.avatar_url,u.name)
      +'<div class="meta"><div class="nm">'+nameHtml(u.name,u.name_style,u.level)+'</div>'
      +'<div class="last">星语号 '+esc(u.xingyu_no)+(u.bio?' · '+esc(u.bio):'')+'</div></div></div>';
    }).join('');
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
      return '<option value="'+b[0]+'"'+(state.bubble===b[0]?' selected':'')+'>'+b[1]+'</option>';
    }).join('');
    document.getElementById('app').innerHTML=
    '<div class="topbar"><div class="title">👑 我</div></div>'
    +'<div class="card" style="text-align:center">'+avatarHtml(u.avatar_url,u.name,true)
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
    +'<button class="btn btn2" id="avatarBtn">🖼️ 上传头像</button>'
    +'<button class="btn" id="saveBtn" style="margin-top:10px">保存</button></div>'
    +'<button class="btn btn2" id="logoutBtn">退出登录</button>'
    +'<div class="small" style="margin-top:14px">© song / 福音传递爱 · 星语</div>'+tabsHtml();
    bindTabs();
    var avatarKey=null;
    document.getElementById('avatarBtn').onclick=function(){
      var pick=document.getElementById('filePick');
      pick.accept='image/*';pick.value='';
      pick.onchange=function(){
        if(!pick.files[0])return;
        toast('头像上传中…');
        uploadFile(pick.files[0]).then(function(up){avatarKey=up.media_key;toast('头像已上传，点保存');})
        .catch(function(e){toast(e.message);});
      };
      pick.click();
    };
    document.getElementById('saveBtn').onclick=function(){
      state.bubble=document.getElementById('pBubble').value;
      localStorage.setItem('xl_bubble',state.bubble);
      var body={name:document.getElementById('pName').value,bio:document.getElementById('pBio').value,
        name_style:document.getElementById('pStyle').value,bubble:state.bubble};
      if(avatarKey)body.avatar_key=avatarKey;
      api('/api/profile',{method:'POST',body:body}).then(function(dd){
        state.me=dd.user;toast('保存成功');renderMe();
      }).catch(function(e){toast(e.message);});
    };
    document.getElementById('logoutBtn').onclick=function(){
      state.token='';state.me=null;localStorage.removeItem('xl_token');renderAuth('login');
    };
  }).catch(function(e){toast(e.message);renderAuth('login');});
}

/* 星语智能助手：走星语服务器免费模型，用户填自己的 OpenRouter Key */
var AI_MODELS=['google/gemma-4-31b-it:free','google/gemma-4-26b-a4b-it:free','meta/muse-ember-1.1:free'];
var aiHistory=[];
function renderAI(){
  var key=localStorage.getItem('xl_or_key')||'';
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
      +'<div class="bubble '+(who==='me'?'b-'+state.bubble:'b-star')+'">'+esc(text).replace(/\\n/g,'<br>')+'</div>';
    log.appendChild(d);window.scrollTo(0,document.body.scrollHeight);
    return d;
  }
  if(!aiHistory.length)bubble('ai','你好，我是星语 ✨ 填好上面的免费 Key 就能跟我聊天，问圣经、写文案、想点子都行。');
  else aiHistory.forEach(function(m){bubble(m.role==='user'?'me':'ai',m.content);});
  document.getElementById('aiKeySave').onclick=function(){
    var v=document.getElementById('aiKey').value.trim();
    if(!v){toast('先粘贴 Key');return;}
    localStorage.setItem('xl_or_key',v);toast('Key 已保存到本机');renderAI();
  };
  function send(){
    var input=document.getElementById('aiInput');
    var text=input.value.trim();if(!text)return;
    var k=localStorage.getItem('xl_or_key')||'';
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


/* 启动：有 token 先验证 */
if(state.token){
  api('/api/me').then(function(d){state.me=d.user;renderMain();})
  .catch(function(){state.token='';localStorage.removeItem('xl_token');renderAuth('login');});
}else{
  renderAuth('login');
}
</script></body></html>`;
