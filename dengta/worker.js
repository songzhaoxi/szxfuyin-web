// 《NovaGate 新星智门》综合门户建站（原《灯塔一页》更名，数据库表名保留兼容） — Cloudflare Worker + D1 单文件全栈
// 原创品牌与代码 © song。蒸馏 Glance(AGPL-3.0)/Homepage(GPL-3.0)/Dashy(MIT)/Homarr(Apache-2.0)/LinkStack(AGPL-3.0) 整套模板板块插件架构，不复制其代码、品牌、界面素材。
// 真账号（手机号+密码+恢复码）、真持久化（D1）、公开主页服务端渲染、链接点击与访问统计。

const THEMES = {
  "深海金": ["#0b2a4a", "#f2c14e", "#ffffff"],
  "橄榄绿": ["#2f4a2a", "#d9e6a3", "#ffffff"],
  "葡萄紫": ["#3b2a5d", "#e3c8ff", "#ffffff"],
  "砖红暖": ["#6d2b23", "#ffd9a0", "#ffffff"],
  "湖水青": ["#0f4c4c", "#a7e8e0", "#ffffff"],
  "米白简": ["#f5efe2", "#8a5a1e", "#2b2118"],
};
const RESERVED = new Set(["api","p","go","admin","login","register","discover","health","www","app","dengta","baichuan","qiming","tiangong","zhaoxi","novagate","portal"]);

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS dengta_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT UNIQUE NOT NULL, email TEXT DEFAULT '',
      name TEXT NOT NULL, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, recovery_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER UNIQUE NOT NULL, slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL, subtitle TEXT DEFAULT '', intro TEXT DEFAULT '', theme TEXT DEFAULT '深海金',
      published INTEGER DEFAULT 1, views INTEGER DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT, page_id INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
      note TEXT DEFAULT '', sort INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1, clicks INTEGER DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS dengta_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, page_id INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      published INTEGER DEFAULT 1, views INTEGER DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    // 社区论坛 / 商城 / 会员积分（原创板块，只学通用功能概念，不复制任何第三方主题代码素材）
    `CREATE TABLE IF NOT EXISTS dengta_topics (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      views INTEGER DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, topic_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
      body TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL,
      price_cents INTEGER NOT NULL, descr TEXT DEFAULT '', status INTEGER DEFAULT 1,
      created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL, product_name TEXT NOT NULL, price_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_unpaid', created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_points (
      user_id INTEGER PRIMARY KEY, points INTEGER DEFAULT 0, updated_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS dengta_checkins (
      user_id INTEGER NOT NULL, day TEXT NOT NULL, points INTEGER NOT NULL,
      created_at INTEGER NOT NULL, PRIMARY KEY(user_id, day))`,
    // 星语 <-> DSH Go 出站中继（纯新增表，不动现有数据）
    `CREATE TABLE IF NOT EXISTS relay_channels (
      id TEXT PRIMARY KEY, owner_token_hash TEXT NOT NULL,
      pair_code_hash TEXT DEFAULT '', pair_expires_at INTEGER DEFAULT 0,
      connector_token_hash TEXT DEFAULT '', connector_name TEXT DEFAULT '',
      dsh_reachable INTEGER DEFAULT 0, dsh_http_status INTEGER DEFAULT 0,
      dsh_detail TEXT DEFAULT '', last_heartbeat_at INTEGER DEFAULT 0,
      paired_at INTEGER DEFAULT 0, muse_token_hash TEXT DEFAULT '',
      muse_pair_code_hash TEXT DEFAULT '', muse_pair_expires_at INTEGER DEFAULT 0,
      muse_last_seen_at INTEGER DEFAULT 0, team_json TEXT DEFAULT '[]',
      team_updated_at INTEGER DEFAULT 0, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS relay_tasks (
      id TEXT PRIMARY KEY, channel_id TEXT NOT NULL,
      from_role TEXT DEFAULT 'xingyu', to_role TEXT DEFAULT 'chief',
      title TEXT DEFAULT '', prompt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      result TEXT DEFAULT '', error TEXT DEFAULT '',
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      claimed_at INTEGER DEFAULT 0, finished_at INTEGER DEFAULT 0)`,
    `CREATE INDEX IF NOT EXISTS idx_relay_tasks_channel ON relay_tasks(channel_id, status, created_at)`,
  ];
  for (const s of stmts) await db.prepare(s).run();
  // 中继三方通道补列（旧库兼容，已有列时忽略错误）
  for (const m of [
    "ALTER TABLE relay_channels ADD COLUMN muse_token_hash TEXT DEFAULT ''",
    "ALTER TABLE relay_channels ADD COLUMN muse_pair_code_hash TEXT DEFAULT ''",
    "ALTER TABLE relay_channels ADD COLUMN muse_pair_expires_at INTEGER DEFAULT 0",
    "ALTER TABLE relay_channels ADD COLUMN muse_last_seen_at INTEGER DEFAULT 0",
    "ALTER TABLE relay_tasks ADD COLUMN from_role TEXT DEFAULT 'xingyu'",
    "ALTER TABLE relay_tasks ADD COLUMN to_role TEXT DEFAULT 'chief'",
    "ALTER TABLE relay_channels ADD COLUMN team_json TEXT DEFAULT '[]'",
    "ALTER TABLE relay_channels ADD COLUMN team_updated_at INTEGER DEFAULT 0",
  ]) { try { await db.prepare(m).run(); } catch {} }
  schemaReady = true;
}

const enc = new TextEncoder();
function hex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""); }
function randHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a.buffer); }
async function sha256(s) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" }, key, 256);
  return hex(bits);
}
function recoveryCode() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; const a = new Uint8Array(8); crypto.getRandomValues(a);
  const s = [...a].map(b => chars[b % chars.length]).join("");
  return `DT-${s.slice(0, 4)}-${s.slice(4)}`;
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}
function fail(msg, status = 400) { return json({ ok: false, error: msg }, status); }
async function bodyJson(req) { try { return await req.json(); } catch { return {}; } }
function validPhone(p) { return /^1[3-9]\d{9}$/.test(String(p || "").trim()); }
function validSlug(s) { return /^[a-z0-9][a-z0-9-]{2,29}$/.test(s) && !RESERVED.has(s); }
function validHttps(u) { try { const x = new URL(u); return x.protocol === "https:"; } catch { return false; } }

async function makeSession(db, userId) {
  const token = randHex(32);
  await db.prepare("INSERT INTO dengta_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
    .bind(await sha256(token), userId, Date.now() + 30 * 864e5).run();
  return token;
}
async function authUser(db, req) {
  const h = req.headers.get("authorization") || "";
  if (!h.startsWith("Bearer ")) return null;
  const row = await db.prepare(
    `SELECT u.* FROM dengta_sessions s JOIN dengta_users u ON u.id=s.user_id
     WHERE s.token_hash=? AND s.expires_at>?`).bind(await sha256(h.slice(7)), Date.now()).first();
  return row || null;
}
function publicUser(u) { return { id: u.id, phone: u.phone, email: u.email, name: u.name }; }
async function myPage(db, userId) {
  return await db.prepare("SELECT * FROM dengta_pages WHERE user_id=?").bind(userId).first();
}

// ---- VIP会员 + 积分签到（原创规则；支付未开通，不假开通） ----
const CHECKIN_POINTS = 10;
const LEVELS = [[0, "新星会员"], [50, "闪耀会员"], [150, "星辉会员"], [300, "星辰会员"], [600, "银河会员"], [1000, "宇宙会员"]];
const VIP_TIERS = [
  { id: "free", name: "免费会员", price: "免费", benefits: ["建专属主页与网址", "社区发话题、回复", "商城上架与下单意向", "每日签到得积分升级"] },
  { id: "vip", name: "VIP会员", price: "支付未开通", benefits: ["免费会员全部权益", "主页 VIP 标识（开通后）", "更多模板与插件（开通后）", "优先展示（开通后）"] },
  { id: "svip", name: "SVIP会员", price: "支付未开通", benefits: ["VIP 全部权益", "主页 SVIP 标识（开通后）", "专属主题（开通后）", "最高优先展示（开通后）"] },
];
function levelFor(points) {
  let i = 0;
  while (i + 1 < LEVELS.length && points >= LEVELS[i + 1][0]) i++;
  const next = i + 1 < LEVELS.length ? LEVELS[i + 1][0] : null;
  return { level: i + 1, level_title: "Lv" + (i + 1) + " " + LEVELS[i][1],
           next_at: next, to_next: next === null ? 0 : next - points };
}
function todayKey() { // Asia/Shanghai 当天
  return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
}
async function memberInfo(db, user) {
  if (!user) return null;
  const row = await db.prepare("SELECT points FROM dengta_points WHERE user_id=?").bind(user.id).first();
  const points = row ? row.points : 0;
  const chk = await db.prepare("SELECT day FROM dengta_checkins WHERE user_id=? AND day=?")
    .bind(user.id, todayKey()).first();
  return { points, ...levelFor(points), checked_today: !!chk, checkin_points: CHECKIN_POINTS };
}

function publicPageHtml(page, links, posts, origin) {
  const [bg, accent, fg] = THEMES[page.theme] || THEMES["深海金"];
  const linkHtml = links.map(l =>
    `<a class="link" href="${origin}/go/${l.id}" rel="noopener"><b>${esc(l.title)}</b>${l.note ? `<span>${esc(l.note)}</span>` : ""}</a>`).join("");
  const postHtml = posts.map(p =>
    `<a class="post" href="${origin}/p/${esc(page.slug)}/a/${p.id}"><b>${esc(p.title)}</b><span>${new Date(p.created_at).toLocaleDateString("zh-CN")} · 阅读 ${p.views}</span></a>`).join("");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(page.title)} · NovaGate 新星智门</title><link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20viewBox%3D%220%200%20128%20128%22%20role%3D%22img%22%20aria-label%3D%22NovaGate%20%E6%96%B0%E6%98%9F%E6%99%BA%E9%97%A8%E6%A0%87%E5%BF%97%22%3E%0A%3Cdefs%3E%3ClinearGradient%20id%3D%22g%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%2302040f%22/%3E%3Cstop%20offset%3D%22.55%22%20stop-color%3D%22%230a1e4a%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23123a7d%22/%3E%3C/linearGradient%3E%0A%3CradialGradient%20id%3D%22halo%22%20cx%3D%22.5%22%20cy%3D%22.5%22%20r%3D%22.5%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23ffffff%22%20stop-opacity%3D%22.95%22/%3E%3Cstop%20offset%3D%22.3%22%20stop-color%3D%22%237dd3fc%22%20stop-opacity%3D%22.6%22/%3E%3Cstop%20offset%3D%22.65%22%20stop-color%3D%22%23f2a93b%22%20stop-opacity%3D%22.28%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23f2a93b%22%20stop-opacity%3D%220%22/%3E%3C/radialGradient%3E%0A%3ClinearGradient%20id%3D%22gold%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23fff7cc%22/%3E%3Cstop%20offset%3D%22.5%22%20stop-color%3D%22%23f2c14e%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23d97706%22/%3E%3C/linearGradient%3E%0A%3ClinearGradient%20id%3D%22nova%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23ffffff%22/%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23bae6fd%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23f2a93b%22/%3E%3C/linearGradient%3E%3C/defs%3E%0A%3Crect%20x%3D%224%22%20y%3D%224%22%20width%3D%22120%22%20height%3D%22120%22%20rx%3D%2230%22%20fill%3D%22url%28%23g%29%22/%3E%0A%3Ccircle%20cx%3D%2224%22%20cy%3D%2226%22%20r%3D%222%22%20fill%3D%22%23fff%22/%3E%3Ccircle%20cx%3D%22104%22%20cy%3D%2222%22%20r%3D%222.4%22%20fill%3D%22%23fff%22/%3E%3Ccircle%20cx%3D%22112%22%20cy%3D%2258%22%20r%3D%221.8%22%20fill%3D%22%23bae6fd%22/%3E%3Ccircle%20cx%3D%2216%22%20cy%3D%2266%22%20r%3D%221.8%22%20fill%3D%22%23bae6fd%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%2244%22%20fill%3D%22url%28%23halo%29%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%2240%22%20fill%3D%22none%22%20stroke%3D%22url%28%23gold%29%22%20stroke-width%3D%227%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%2240%22%20fill%3D%22none%22%20stroke%3D%22%237dd3fc%22%20stroke-width%3D%222.5%22%20stroke-dasharray%3D%2210%2014%22%20opacity%3D%22.9%22/%3E%0A%3Cpath%20d%3D%22M64%2018%20L72%2048%20L102%2056%20L72%2064%20L64%2094%20L56%2064%20L26%2056%20L56%2048%20Z%22%20fill%3D%22url%28%23nova%29%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%228%22%20fill%3D%22%23ffffff%22/%3E%0A%3Cpath%20d%3D%22M30%20116%20C30%20102%2044%2096%2064%2096%20C84%2096%2098%20102%2098%20116%22%20fill%3D%22none%22%20stroke%3D%22url%28%23gold%29%22%20stroke-width%3D%228%22%20stroke-linecap%3D%22round%22/%3E%0A%3Cpath%20d%3D%22M18%20116%20H110%22%20stroke%3D%22%237dd3fc%22%20stroke-width%3D%225%22%20stroke-linecap%3D%22round%22/%3E%0A%3C/svg%3E">
<meta name="description" content="${esc(page.subtitle || page.intro || page.title)}">
<meta property="og:title" content="${esc(page.title)}"><meta property="og:description" content="${esc(page.subtitle)}">
<style>
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:#fff;font-size:20px;line-height:1.6;background:radial-gradient(1000px 560px at 85% -120px,rgba(56,189,248,.45),transparent 60%),radial-gradient(900px 600px at 0% 10%,rgba(242,193,78,.28),transparent 55%),linear-gradient(180deg,#04122b,#071d33 45%,#030a18);min-height:100vh}
body:before{content:"";position:fixed;inset:0;pointer-events:none;opacity:.55;background-image:radial-gradient(2px 2px at 20px 30px,#fff,transparent),radial-gradient(1.5px 1.5px at 130px 90px,#bae6fd,transparent),radial-gradient(2px 2px at 260px 50px,#fde68a,transparent),radial-gradient(1.5px 1.5px at 340px 140px,#fff,transparent);background-size:380px 220px}
main{max-width:1080px;margin:0 auto;padding:18px 16px 100px;position:relative}
.brand{display:flex;align-items:center;gap:16px;padding:14px 18px;border:1px solid rgba(125,211,252,.35);border-radius:24px;background:linear-gradient(120deg,rgba(255,255,255,.13),rgba(255,255,255,.04));backdrop-filter:blur(14px);box-shadow:0 18px 50px rgba(0,0,0,.35)}
.logo{width:92px;height:92px;flex:0 0 92px}.logo svg{width:100%;height:100%;display:block;filter:drop-shadow(0 10px 22px rgba(242,193,78,.35))}
.en{letter-spacing:4px;font-size:15px;color:#67e8f9;font-weight:800}h1{font-size:clamp(38px,8vw,58px);margin:0;line-height:1.08;letter-spacing:.5px}.gold{color:#f2c14e}.sub{opacity:.94;font-size:21px;margin:14px 4px}
.card{background:linear-gradient(145deg,rgba(255,255,255,.12),rgba(255,255,255,.045));border:1px solid rgba(125,211,252,.32);border-radius:24px;padding:22px;margin:18px 0;box-shadow:0 16px 44px rgba(0,0,0,.28);backdrop-filter:blur(12px)}
label{display:block;font-size:18px;margin:14px 0 5px;opacity:.95}input,textarea,select{width:100%;font-size:20px;padding:15px;border-radius:14px;border:1px solid #7fa3c4;background:#fff;color:#12263a}textarea{min-height:110px}
button{font-size:21px;font-weight:800;padding:15px 22px;border:0;border-radius:16px;background:linear-gradient(135deg,#ffe08a,#f2c14e 55%,#d97706);color:#071d33;cursor:pointer;margin:8px 6px 8px 0;box-shadow:0 10px 24px rgba(242,193,78,.25)}button:active{transform:scale(.98)}button.ghost{background:rgba(255,255,255,.06);color:#f2c14e;border:2px solid #f2c14e;box-shadow:none}button.small{font-size:17px;padding:9px 14px}
.row{display:flex;gap:10px;flex-wrap:wrap}.row>*{flex:1}.row input{flex:3}
nav{position:fixed;left:0;right:0;bottom:0;background:rgba(4,18,43,.94);display:flex;border-top:1px solid #f2c14e;z-index:9}nav button{flex:1;background:none;color:#fff;border-radius:0;margin:0;padding:16px 2px;font-size:19px;box-shadow:none}nav button.on{color:#f2c14e}
.item{border-top:1px solid rgba(255,255,255,.22);padding:14px 0}.item b{font-size:22px}.muted{opacity:.85;font-size:17px}.msg{white-space:pre-wrap;color:#ffe9a8;font-size:19px;margin:10px 2px}a{color:#f2c14e}
.stat{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:18px 0}.stat div{text-align:center;background:linear-gradient(145deg,rgba(255,255,255,.13),rgba(255,255,255,.04));border:1px solid rgba(242,193,78,.4);border-radius:20px;padding:16px 6px;font-size:17px}.stat b{display:block;font-size:34px;color:#f2c14e}
h2{font-size:32px;margin:4px 0 14px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.cat{position:relative;overflow:hidden;text-align:left;color:#fff;border:1px solid rgba(255,255,255,.35);border-radius:22px;padding:20px;font-size:26px;font-weight:900;min-height:132px;box-shadow:0 16px 36px rgba(0,0,0,.3)}
.cat span{display:block;font-size:17px;font-weight:500;opacity:.92;margin-top:6px;line-height:1.45}.cat i{font-style:normal;display:inline-flex;width:48px;height:48px;align-items:center;justify-content:center;border-radius:15px;background:rgba(255,255,255,.22);font-size:25px;margin-bottom:10px}
.cat:nth-child(1){background:linear-gradient(135deg,#0ea5e9,#1d4ed8)}.cat:nth-child(2){background:linear-gradient(135deg,#8b5cf6,#4c1d95)}.cat:nth-child(3){background:linear-gradient(135deg,#ec4899,#9d174d)}.cat:nth-child(4){background:linear-gradient(135deg,#f59e0b,#b45309)}.cat:nth-child(5){background:linear-gradient(135deg,#10b981,#065f46)}.cat:nth-child(6){background:linear-gradient(135deg,#f97316,#9a3412)}.cat:nth-child(7){background:linear-gradient(135deg,#06b6d4,#155e75)}.cat:nth-child(8){background:linear-gradient(135deg,#eab308,#854d0e)}
.plat{display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.09);border:1px solid rgba(125,211,252,.35);border-radius:18px;padding:16px;font-size:20px;font-weight:800;color:#fff;text-decoration:none}.plat i{font-style:normal;width:42px;height:42px;flex:0 0 42px;display:inline-flex;align-items:center;justify-content:center;border-radius:13px;background:linear-gradient(135deg,#f2c14e,#38bdf8);color:#071d33}
.hero{padding:30px 22px;text-align:left;border-radius:28px;margin:20px 0;background:linear-gradient(120deg,rgba(14,165,233,.28),rgba(242,193,78,.16)),rgba(255,255,255,.07);border:1px solid rgba(242,193,78,.5);box-shadow:0 24px 60px rgba(0,0,0,.35)}
.hero h2{font-size:clamp(36px,8vw,54px);line-height:1.15;margin:10px 0}.badge{display:inline-block;padding:6px 14px;border-radius:999px;background:rgba(242,193,78,.18);border:1px solid #f2c14e;color:#ffe08a;font-weight:800;font-size:17px}
.hot button{font-size:17px;padding:9px 15px;border-radius:999px;background:rgba(255,255,255,.12);color:#fff;border:1px solid rgba(255,255,255,.35);box-shadow:none}
.quick{display:grid;grid-template-columns:1fr 1fr;gap:12px}.quick a{display:block;padding:18px;border-radius:20px;background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.25);color:#fff;text-decoration:none;font-weight:900;font-size:22px}.quick span{display:block;font-size:16px;font-weight:400;opacity:.85;margin-top:4px}
.widgets{display:grid;grid-template-columns:1fr 1fr;gap:12px}.widget{padding:18px;border-radius:20px;background:rgba(3,10,24,.45);border:1px solid rgba(125,211,252,.35)}.widget b{font-size:28px;color:#7dd3fc}.sect{display:flex;align-items:center;gap:12px;margin:28px 2px 12px}.sect h2{margin:0}.sect:before{content:"";width:8px;height:34px;border-radius:99px;background:linear-gradient(#f2c14e,#38bdf8)}
@media(min-width:760px){.grid{grid-template-columns:repeat(4,1fr)}.quick{grid-template-columns:repeat(4,1fr)}.widgets{grid-template-columns:repeat(4,1fr)}}
@media(max-width:520px){.brand{gap:12px;padding:12px}.logo{width:72px;height:72px;flex-basis:72px}.grid{gap:10px}.cat{padding:16px;font-size:23px;min-height:124px}.plat{font-size:18px;padding:13px}}
</style></head><body><main>
<div class="avatar">${esc([...page.title][0] || "川")}</div>
<h1>${esc(page.title)}</h1>${page.subtitle ? `<div class="sub">${esc(page.subtitle)}</div>` : ""}
${page.intro ? `<div class="intro">${esc(page.intro)}</div>` : ""}
${linkHtml}${posts.length ? `<h2>文章</h2>${postHtml}` : ""}
<footer>由 <a href="${origin}/">NovaGate 新星智门</a> 建站 · © song</footer></main></body></html>`;
}
function articleHtml(page, post, origin) {
  const [bg, accent, fg] = THEMES[page.theme] || THEMES["深海金"];
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(post.title)} · ${esc(page.title)}</title>
<style>body{margin:0;font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;background:${bg};color:${fg};font-size:20px;line-height:1.85}
main{max-width:720px;margin:0 auto;padding:28px 20px 60px}h1{font-size:32px;line-height:1.35}
.meta{opacity:.8;font-size:16px}.body{white-space:pre-wrap;margin-top:20px}a{color:${accent};font-size:18px}</style></head>
<body><main><a href="${origin}/p/${esc(page.slug)}">← 返回 ${esc(page.title)}</a>
<h1>${esc(post.title)}</h1><div class="meta">${new Date(post.created_at).toLocaleString("zh-CN")} · 阅读 ${post.views}</div>
<div class="body">${esc(post.body)}</div></main></body></html>`;
}


// ---- 星语 <-> Chief(DSH Go) <-> Muse 三方出站中继 ----
// 星语页面是 HTTPS，直连手机本机 http://127.0.0.1:3080 会被浏览器拦截，
// 且 DSH 本机引擎有会话与 Host/Origin 校验。改走出站中继：Chief 连接器
// 在 DSH Go 本机环境主动连本服务器（HTTPS）配对/心跳/轮询/回传；
// 星语、Chief、Muse 三方都能发任务/消息、接任务、回结果，消息标明
// from_role/to_role。token 与配对码只存 SHA-256 哈希；配对码 10 分钟
// 有效且一次性；任务 30 分钟过期。
const RELAY_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type,authorization",
  "access-control-max-age": "86400",
};
const RELAY_ROLES = ["xingyu", "chief", "muse"];
function relayJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json; charset=utf-8", ...RELAY_CORS } });
}
function relayFail(msg, status = 400) { return relayJson({ ok: false, error: msg }, status); }
function relayPairCode() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const a = new Uint8Array(8); crypto.getRandomValues(a);
  const t = [...a].map(b => chars[b % chars.length]).join("");
  return t.slice(0, 4) + "-" + t.slice(4);
}
function bearer(req) {
  const h = req.headers.get("authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}
// 任一参与方鉴权：owner_token=xingyu，connector_token=chief，muse_token=muse
async function relayAuth(db, req, channelId) {
  const tok = bearer(req);
  if (!tok) return null;
  const hash = await sha256(tok);
  let ch = null;
  if (channelId) ch = await db.prepare("SELECT * FROM relay_channels WHERE id=?").bind(channelId).first();
  else ch = await db.prepare(
    "SELECT * FROM relay_channels WHERE (connector_token_hash=? AND connector_token_hash<>'') OR (muse_token_hash=? AND muse_token_hash<>'') OR owner_token_hash=?")
    .bind(hash, hash, hash).first();
  if (!ch) return null;
  if (ch.owner_token_hash === hash) return { ch, role: "xingyu" };
  if (ch.connector_token_hash && ch.connector_token_hash === hash) return { ch, role: "chief" };
  if (ch.muse_token_hash && ch.muse_token_hash === hash) return { ch, role: "muse" };
  return null;
}
async function relayExpireTasks(db, channelId) {
  await db.prepare(
    "UPDATE relay_tasks SET status='expired', finished_at=? WHERE channel_id=? AND status IN ('pending','running') AND expires_at<?")
    .bind(Date.now(), channelId, Date.now()).run();
}
function relayTaskView(t) {
  return { id: t.id, channel_id: t.channel_id, from_role: t.from_role || "xingyu",
    to_role: t.to_role || "chief", title: t.title, prompt: t.prompt,
    status: t.status, result: t.result, error: t.error,
    created_at: t.created_at, expires_at: t.expires_at,
    claimed_at: t.claimed_at, finished_at: t.finished_at };
}
async function handleRelay(req, db, path, url) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: RELAY_CORS });
  const now = Date.now();

  // 星语创建频道：owner_token(星语) + Chief 配对码 + Muse 配对码
  if (path === "/api/relay/channels" && req.method === "POST") {
    const id = "ch_" + randHex(9);
    const ownerToken = randHex(32);
    const code = relayPairCode(), museCode = relayPairCode();
    const pairExpires = now + 10 * 60 * 1000;
    await db.prepare(
      "INSERT INTO relay_channels(id,owner_token_hash,pair_code_hash,pair_expires_at,muse_pair_code_hash,muse_pair_expires_at,created_at) VALUES(?,?,?,?,?,?,?)")
      .bind(id, await sha256(ownerToken), await sha256(code), pairExpires,
        await sha256(museCode), pairExpires, now).run();
    return relayJson({ ok: true, channel_id: id, owner_token: ownerToken,
      pair_code: code, muse_pair_code: museCode, pair_expires_at: pairExpires });
  }
  // 重新生成配对码（星语 owner 鉴权，role=chief|muse）
  const regen = path.match(/^\/api\/relay\/channels\/([\w-]+)\/pair-code$/);
  if (regen && req.method === "POST") {
    const auth = await relayAuth(db, req, regen[1]);
    if (!auth || auth.role !== "xingyu") return relayFail("频道不存在或 owner_token 不正确", 401);
    const b = await bodyJson(req);
    const role = b.role === "muse" ? "muse" : "chief";
    const code = relayPairCode();
    const pairExpires = now + 10 * 60 * 1000;
    if (role === "muse")
      await db.prepare("UPDATE relay_channels SET muse_pair_code_hash=?,muse_pair_expires_at=? WHERE id=?")
        .bind(await sha256(code), pairExpires, auth.ch.id).run();
    else
      await db.prepare("UPDATE relay_channels SET pair_code_hash=?,pair_expires_at=? WHERE id=?")
        .bind(await sha256(code), pairExpires, auth.ch.id).run();
    return relayJson({ ok: true, channel_id: auth.ch.id, role, pair_code: code, pair_expires_at: pairExpires });
  }
  // Chief 连接器 / Muse 用配对码注册（一次性，按码识别角色）
  if (path === "/api/relay/pair" && req.method === "POST") {
    const b = await bodyJson(req);
    const code = String(b.pair_code || "").trim().toUpperCase();
    if (!code) return relayFail("请填写配对码");
    const hash = await sha256(code);
    const chiefCh = await db.prepare(
      "SELECT * FROM relay_channels WHERE pair_code_hash=? AND pair_code_hash<>'' AND pair_expires_at>?")
      .bind(hash, now).first();
    if (chiefCh) {
      const token = randHex(32);
      await db.prepare(
        "UPDATE relay_channels SET connector_token_hash=?,connector_name=?,pair_code_hash='',pair_expires_at=0,paired_at=?,last_heartbeat_at=? WHERE id=?")
        .bind(await sha256(token), String(b.connector_name || "DSH Go 本机连接器").slice(0, 60), now, now, chiefCh.id).run();
      return relayJson({ ok: true, channel_id: chiefCh.id, role: "chief", connector_token: token });
    }
    const museCh = await db.prepare(
      "SELECT * FROM relay_channels WHERE muse_pair_code_hash=? AND muse_pair_code_hash<>'' AND muse_pair_expires_at>?")
      .bind(hash, now).first();
    if (museCh) {
      const token = randHex(32);
      await db.prepare(
        "UPDATE relay_channels SET muse_token_hash=?,muse_pair_code_hash='',muse_pair_expires_at=0,muse_last_seen_at=? WHERE id=?")
        .bind(await sha256(token), now, museCh.id).run();
      return relayJson({ ok: true, channel_id: museCh.id, role: "muse", connector_token: token });
    }
    return relayFail("配对码不正确或已过期，请在星语里重新生成", 401);
  }
  // 心跳：Chief 上报本机 DSH 探测；Muse 上报在线
  if (path === "/api/relay/heartbeat" && req.method === "POST") {
    const auth = await relayAuth(db, req, "");
    if (!auth || auth.role === "xingyu") return relayFail("未配对或 token 不正确", 401);
    const b = await bodyJson(req);
    if (auth.role === "muse") {
      await db.prepare("UPDATE relay_channels SET muse_last_seen_at=? WHERE id=?")
        .bind(now, auth.ch.id).run();
    } else {
      const dsh = (b && typeof b.dsh === "object" && b.dsh) || {};
      // Chief 团队名单上报（Muse/星语作总管调度，团队状态显示在星语远程页）
      let teamJson = null;
      if (Array.isArray(b.team)) {
        teamJson = JSON.stringify(b.team.slice(0, 50).map(m => ({
          name: String((m && m.name) || "").slice(0, 60),
          role: String((m && m.role) || "").slice(0, 60),
          status: String((m && m.status) || "").slice(0, 60),
        })).filter(m => m.name));
      }
      if (teamJson !== null)
        await db.prepare(
          "UPDATE relay_channels SET last_heartbeat_at=?,dsh_reachable=?,dsh_http_status=?,dsh_detail=?,team_json=?,team_updated_at=? WHERE id=?")
          .bind(now, dsh.reachable ? 1 : 0, Number(dsh.http_status || 0) | 0,
            String(dsh.detail || "").slice(0, 200), teamJson, now, auth.ch.id).run();
      else
        await db.prepare(
          "UPDATE relay_channels SET last_heartbeat_at=?,dsh_reachable=?,dsh_http_status=?,dsh_detail=? WHERE id=?")
          .bind(now, dsh.reachable ? 1 : 0, Number(dsh.http_status || 0) | 0,
            String(dsh.detail || "").slice(0, 200), auth.ch.id).run();
    }
    return relayJson({ ok: true, channel_id: auth.ch.id, role: auth.role, server_time: now });
  }
  // 查三方状态（任一参与方）
  if (path === "/api/relay/status" && req.method === "GET") {
    const auth = await relayAuth(db, req, url.searchParams.get("channel_id") || "");
    if (!auth) return relayFail("频道不存在或 token 不正确", 401);
    const ch = auth.ch;
    const paired = !!ch.connector_token_hash;
    const online = paired && ch.last_heartbeat_at > 0 && now - ch.last_heartbeat_at < 90000;
    const musePaired = !!ch.muse_token_hash;
    const museOnline = musePaired && ch.muse_last_seen_at > 0 && now - ch.muse_last_seen_at < 15 * 60 * 1000;
    return relayJson({ ok: true, channel_id: ch.id, your_role: auth.role,
      paired, online, connector_name: ch.connector_name, paired_at: ch.paired_at,
      last_heartbeat_at: ch.last_heartbeat_at,
      dsh: { reachable: !!ch.dsh_reachable, http_status: ch.dsh_http_status, detail: ch.dsh_detail },
      muse_paired: musePaired, muse_online: museOnline, muse_last_seen_at: ch.muse_last_seen_at || 0,
      team: (() => { try { return JSON.parse(ch.team_json || "[]"); } catch { return []; } })(),
      team_updated_at: ch.team_updated_at || 0,
      server_time: now });
  }
  // 发任务/消息（任一参与方，to 指定接收方，默认 chief）
  if (path === "/api/relay/tasks" && req.method === "POST") {
    const b = await bodyJson(req);
    const auth = await relayAuth(db, req, String(b.channel_id || ""));
    if (!auth) return relayFail("频道不存在或 token 不正确", 401);
    const to = RELAY_ROLES.includes(b.to) ? b.to : "chief";
    const prompt = String(b.prompt || "").trim().slice(0, 8000);
    if (!prompt) return relayFail("请填写任务内容");
    const id = "task_" + randHex(9);
    const expires = now + 30 * 60 * 1000;
    await db.prepare(
      "INSERT INTO relay_tasks(id,channel_id,from_role,to_role,title,prompt,status,created_at,expires_at) VALUES(?,?,?,?,?,?, 'pending',?,?)")
      .bind(id, auth.ch.id, auth.role, to, String(b.title || "").slice(0, 120), prompt, now, expires).run();
    return relayJson({ ok: true, task_id: id, from_role: auth.role, to_role: to,
      status: "pending", expires_at: expires });
  }
  // 按接收方拉取待办（领取即 running；Muse 定时轮询用这个）
  if (path === "/api/relay/tasks/next" && req.method === "GET") {
    const auth = await relayAuth(db, req, url.searchParams.get("channel_id") || "");
    if (!auth) return relayFail("未配对或 token 不正确", 401);
    if (auth.role === "muse")
      await db.prepare("UPDATE relay_channels SET muse_last_seen_at=? WHERE id=?").bind(now, auth.ch.id).run();
    await relayExpireTasks(db, auth.ch.id);
    const t = await db.prepare(
      "SELECT * FROM relay_tasks WHERE channel_id=? AND to_role=? AND status='pending' ORDER BY created_at LIMIT 1")
      .bind(auth.ch.id, auth.role).first();
    if (!t) return relayJson({ ok: true, task: null });
    const r = await db.prepare(
      "UPDATE relay_tasks SET status='running',claimed_at=? WHERE id=? AND status='pending'")
      .bind(now, t.id).run();
    if (!r.meta || r.meta.changes !== 1) return relayJson({ ok: true, task: null });
    t.status = "running"; t.claimed_at = now;
    return relayJson({ ok: true, task: relayTaskView(t) });
  }
  // 回传结果（只有接收方本人能回）
  const resultMatch = path.match(/^\/api\/relay\/tasks\/([\w-]+)\/result$/);
  if (resultMatch && req.method === "POST") {
    const auth = await relayAuth(db, req, "");
    if (!auth) return relayFail("未配对或 token 不正确", 401);
    const b = await bodyJson(req);
    const status = ["done", "failed", "unverified"].includes(b.status) ? b.status : "done";
    const r = await db.prepare(
      "UPDATE relay_tasks SET status=?,result=?,error=?,finished_at=? WHERE id=? AND channel_id=? AND to_role=? AND status IN ('pending','running')")
      .bind(status, String(b.result || "").slice(0, 20000), String(b.error || "").slice(0, 2000),
        now, resultMatch[1], auth.ch.id, auth.role).run();
    if (!r.meta || r.meta.changes !== 1) return relayFail("任务不存在、已结束或不是给你的", 404);
    return relayJson({ ok: true, task_id: resultMatch[1], status });
  }
  // 查任务（任一参与方）
  const taskMatch = path.match(/^\/api\/relay\/tasks\/([\w-]+)$/);
  if (taskMatch && req.method === "GET") {
    const auth = await relayAuth(db, req, url.searchParams.get("channel_id") || "");
    if (!auth) return relayFail("频道不存在或 token 不正确", 401);
    await relayExpireTasks(db, auth.ch.id);
    const t = await db.prepare("SELECT * FROM relay_tasks WHERE id=? AND channel_id=?")
      .bind(taskMatch[1], auth.ch.id).first();
    if (!t) return relayFail("任务不存在", 404);
    return relayJson({ ok: true, task: relayTaskView(t) });
  }
  // 列最近任务（任一参与方，可按 to/from 过滤）
  if (path === "/api/relay/tasks" && req.method === "GET") {
    const auth = await relayAuth(db, req, url.searchParams.get("channel_id") || "");
    if (!auth) return relayFail("频道不存在或 token 不正确", 401);
    await relayExpireTasks(db, auth.ch.id);
    const rows = (await db.prepare(
      "SELECT * FROM relay_tasks WHERE channel_id=? ORDER BY created_at DESC LIMIT 50")
      .bind(auth.ch.id).all()).results;
    return relayJson({ ok: true, tasks: rows.map(relayTaskView) });
  }
  return relayFail("未知中继端点", 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    const db = env.DB;
    if (!db) return fail("数据库未绑定", 500);
    await ensureSchema(db);

    if (path === "/api/health") return json({ ok: true, app: "NovaGate 新星智门", brand: "NovaGate", slogan: "新星开智门，万象汇一页", themes: Object.keys(THEMES), time: Date.now() });
    if ((path === "/" || path === "/index.html") && (req.method === "GET" || req.method === "HEAD"))
      return new Response(req.method === "HEAD" ? null : APP_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (path === "/favicon.ico") return new Response(null, { status: 204 });
    if (path.startsWith("/api/relay/")) return handleRelay(req, db, path, url);

    // ---- 账号 ----
    if (path === "/api/register" && req.method === "POST") {
      const b = await bodyJson(req);
      const phone = String(b.phone || "").trim(), name = String(b.name || "").trim().slice(0, 30);
      const email = String(b.email || "").trim().slice(0, 80), password = String(b.password || "");
      if (!validPhone(phone)) return fail("请输入正确的11位手机号");
      if (!name) return fail("请填写名字");
      if (password.length < 6) return fail("密码至少6位");
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail("邮箱格式不正确");
      const exist = await db.prepare("SELECT id FROM dengta_users WHERE phone=?").bind(phone).first();
      if (exist) return fail("这个手机号已注册，请直接登录");
      const salt = randHex(16), code = recoveryCode();
      const r = await db.prepare(
        "INSERT INTO dengta_users(phone,email,name,pass_hash,salt,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?)")
        .bind(phone, email, name, await hashPassword(password, salt), salt, await sha256(code), Date.now()).run();
      const user = await db.prepare("SELECT * FROM dengta_users WHERE id=?").bind(r.meta.last_row_id).first();
      return json({ ok: true, token: await makeSession(db, user.id), user: publicUser(user), recovery_code: code });
    }
    if (path === "/api/login" && req.method === "POST") {
      const b = await bodyJson(req);
      const account = String(b.account || b.phone || "").trim(), password = String(b.password || "");
      const user = await db.prepare("SELECT * FROM dengta_users WHERE phone=? OR (email<>'' AND email=?)")
        .bind(account, account).first();
      if (!user || (await hashPassword(password, user.salt)) !== user.pass_hash) return fail("账号或密码不正确", 401);
      return json({ ok: true, token: await makeSession(db, user.id), user: publicUser(user) });
    }
    if (path === "/api/reset" && req.method === "POST") {
      const b = await bodyJson(req);
      const phone = String(b.phone || "").trim(), code = String(b.recovery_code || "").trim().toUpperCase();
      const password = String(b.new_password || "");
      if (password.length < 6) return fail("新密码至少6位");
      const user = await db.prepare("SELECT * FROM dengta_users WHERE phone=?").bind(phone).first();
      if (!user || (await sha256(code)) !== user.recovery_hash) return fail("手机号或恢复码不正确", 401);
      const salt = randHex(16), newCode = recoveryCode();
      await db.prepare("UPDATE dengta_users SET pass_hash=?,salt=?,recovery_hash=? WHERE id=?")
        .bind(await hashPassword(password, salt), salt, await sha256(newCode), user.id).run();
      await db.prepare("DELETE FROM dengta_sessions WHERE user_id=?").bind(user.id).run();
      return json({ ok: true, token: await makeSession(db, user.id), user: publicUser(user), recovery_code: newCode });
    }

    // ---- 公开页与跳转 ----
    const goMatch = path.match(/^\/go\/(\d+)$/);
    if (goMatch && req.method === "GET") {
      const link = await db.prepare(
        `SELECT l.* FROM dengta_links l JOIN dengta_pages p ON p.id=l.page_id
         WHERE l.id=? AND l.enabled=1 AND p.published=1`).bind(Number(goMatch[1])).first();
      if (!link) return new Response("链接不存在或已停用", { status: 404 });
      await db.prepare("UPDATE dengta_links SET clicks=clicks+1 WHERE id=?").bind(link.id).run();
      return Response.redirect(link.url, 302);
    }
    const artMatch = path.match(/^\/p\/([a-z0-9-]+)\/a\/(\d+)$/);
    if (artMatch && req.method === "GET") {
      const page = await db.prepare("SELECT * FROM dengta_pages WHERE slug=? AND published=1").bind(artMatch[1]).first();
      if (!page) return new Response("主页不存在或未发布", { status: 404 });
      const post = await db.prepare("SELECT * FROM dengta_posts WHERE id=? AND page_id=? AND published=1")
        .bind(Number(artMatch[2]), page.id).first();
      if (!post) return new Response("文章不存在或未发布", { status: 404 });
      await db.prepare("UPDATE dengta_posts SET views=views+1 WHERE id=?").bind(post.id).run();
      post.views += 1;
      return new Response(articleHtml(page, post, url.origin), { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    const pageMatch = path.match(/^\/p\/([a-z0-9-]+)$/);
    if (pageMatch && req.method === "GET") {
      const page = await db.prepare("SELECT * FROM dengta_pages WHERE slug=? AND published=1").bind(pageMatch[1]).first();
      if (!page) return new Response("主页不存在或未发布", { status: 404 });
      await db.prepare("UPDATE dengta_pages SET views=views+1 WHERE id=?").bind(page.id).run();
      const links = (await db.prepare("SELECT * FROM dengta_links WHERE page_id=? AND enabled=1 ORDER BY sort,id").bind(page.id).all()).results;
      const posts = (await db.prepare("SELECT * FROM dengta_posts WHERE page_id=? AND published=1 ORDER BY created_at DESC").bind(page.id).all()).results;
      return new Response(publicPageHtml(page, links, posts, url.origin), { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (path === "/api/home" && req.method === "GET") {
      const pages=(await db.prepare("SELECT slug,title,subtitle,theme,views FROM dengta_pages WHERE published=1 ORDER BY views DESC,updated_at DESC LIMIT 12").all()).results;
      const posts=(await db.prepare(`SELECT p.id,p.title,p.views,p.created_at,g.slug,g.title AS page_title FROM dengta_posts p JOIN dengta_pages g ON g.id=p.page_id WHERE p.published=1 AND g.published=1 ORDER BY p.created_at DESC LIMIT 12`).all()).results;
      const topics=(await db.prepare(`SELECT t.id,t.title,t.views,t.created_at,t.updated_at,u.name AS author,(SELECT COUNT(*) FROM dengta_replies r WHERE r.topic_id=t.id) AS replies FROM dengta_topics t JOIN dengta_users u ON u.id=t.user_id ORDER BY t.updated_at DESC,t.id DESC LIMIT 12`).all()).results;
      const products=(await db.prepare(`SELECT p.id,p.name,p.price_cents,p.descr,p.created_at,u.name AS seller FROM dengta_products p JOIN dengta_users u ON u.id=p.user_id WHERE p.status=1 ORDER BY p.id DESC LIMIT 12`).all()).results;
      const c=await db.prepare("SELECT (SELECT COUNT(*) FROM dengta_pages WHERE published=1) pages,(SELECT COUNT(*) FROM dengta_posts WHERE published=1) posts,(SELECT COUNT(*) FROM dengta_users) users,(SELECT COUNT(*) FROM dengta_topics) topics,(SELECT COUNT(*) FROM dengta_products WHERE status=1) products").first();
      return json({ok:true,pages,posts,topics,products,stats:c,categories:["生活","学习","娱乐","资讯","服务","商家","科技","福音"]});
    }
    const oauthMatch=path.match(/^\/api\/auth\/oauth\/(github|google|wechat|douyin|qq|weibo|x|facebook|xiaohongshu|xigua)$/);
    if(oauthMatch && req.method==="GET"){
      const plat=oauthMatch[1];
      const cid=env[plat.toUpperCase()+"_CLIENT_ID"];
      if((plat==="github"||plat==="google")&&cid){
        const redir=url.origin+"/api/auth/oauth/"+plat+"/callback";
        const target=plat==="github"
          ? "https://github.com/login/oauth/authorize?client_id="+encodeURIComponent(cid)+"&redirect_uri="+encodeURIComponent(redir)+"&scope=read:user%20user:email"
          : "https://accounts.google.com/o/oauth2/v2/auth?client_id="+encodeURIComponent(cid)+"&redirect_uri="+encodeURIComponent(redir)+"&response_type=code&scope=openid%20email%20profile";
        return Response.redirect(target,302);
      }
      return new Response("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><body style='font-family:system-ui;background:#0b2a4a;color:#fff;font-size:22px;padding:28px;line-height:1.7'><h1>"+plat+" 登录待开通</h1><p>需在该平台申请免费永久密钥并配置后才能真登录，当前不假登录。请先用手机号+密码或邮箱登录。</p><a style='color:#f2c14e' href='/'>返回 NovaGate 新星智门</a></body>",{headers:{"content-type":"text/html; charset=utf-8"}});
    }
    if (path === "/api/discover" && req.method === "GET") {
      const q = "%" + (url.searchParams.get("q") || "").trim() + "%";
      const rows = (await db.prepare(
        `SELECT slug,title,subtitle,theme,views FROM dengta_pages
         WHERE published=1 AND (title LIKE ? OR subtitle LIKE ? OR slug LIKE ?)
         ORDER BY views DESC, updated_at DESC LIMIT 50`).bind(q, q, q).all()).results;
      return json({ ok: true, pages: rows });
    }

    // ---- 社区论坛 / 商城 / 文章资讯 / 会员（公开读，写操作在登录后） ----
    if (path === "/api/topics" && req.method === "GET") {
      const rows = (await db.prepare(
        `SELECT t.id,t.title,t.body,t.views,t.created_at,t.updated_at,u.name AS author,
         (SELECT COUNT(*) FROM dengta_replies r WHERE r.topic_id=t.id) AS replies
         FROM dengta_topics t JOIN dengta_users u ON u.id=t.user_id
         ORDER BY t.updated_at DESC,t.id DESC LIMIT 50`).all()).results;
      return json({ ok: true, topics: rows });
    }
    const topicMatch = path.match(/^\/api\/topics\/(\d+)$/);
    if (topicMatch && req.method === "GET") {
      const topic = await db.prepare(
        `SELECT t.id,t.title,t.body,t.views,t.created_at,t.updated_at,u.name AS author
         FROM dengta_topics t JOIN dengta_users u ON u.id=t.user_id WHERE t.id=?`)
        .bind(Number(topicMatch[1])).first();
      if (!topic) return fail("话题不存在", 404);
      await db.prepare("UPDATE dengta_topics SET views=views+1 WHERE id=?").bind(topic.id).run();
      topic.views += 1;
      const replies = (await db.prepare(
        `SELECT r.id,r.body,r.created_at,u.name AS author FROM dengta_replies r
         JOIN dengta_users u ON u.id=r.user_id WHERE r.topic_id=? ORDER BY r.id ASC LIMIT 200`)
        .bind(topic.id).all()).results;
      return json({ ok: true, topic, replies });
    }
    if (path === "/api/products" && req.method === "GET") {
      const rows = (await db.prepare(
        `SELECT p.id,p.name,p.price_cents,p.descr,p.created_at,u.name AS seller
         FROM dengta_products p JOIN dengta_users u ON u.id=p.user_id
         WHERE p.status=1 ORDER BY p.id DESC LIMIT 50`).all()).results;
      return json({ ok: true, products: rows.map(r => ({ ...r, price: r.price_cents / 100 })),
                    note: "商城尚未接支付，下单只是意向单，不会扣款。" });
    }
    if (path === "/api/articles" && req.method === "GET") {
      const rows = (await db.prepare(
        `SELECT p.id,p.title,p.views,p.created_at,g.slug,g.title AS page_title
         FROM dengta_posts p JOIN dengta_pages g ON g.id=p.page_id
         WHERE p.published=1 AND g.published=1 ORDER BY p.created_at DESC LIMIT 50`).all()).results;
      return json({ ok: true, articles: rows });
    }
    if (path === "/api/member" && req.method === "GET") {
      const u = await authUser(db, req);
      return json({ ok: true, tiers: VIP_TIERS, payment_open: false,
        note: "VIP/SVIP 支付未开通，当前不收费、不假开通；每日签到积分真实累计升级。",
        me: await memberInfo(db, u) });
    }

    // ---- 登录后 ----
    const user = await authUser(db, req);
    if (path.startsWith("/api/")) {
      if (!user) return fail("请先登录", 401);
      if (path === "/api/me") return json({ ok: true, user: publicUser(user) });
      if (path === "/api/change-password" && req.method === "POST") {
        const b = await bodyJson(req);
        if ((await hashPassword(String(b.old_password || ""), user.salt)) !== user.pass_hash) return fail("旧密码不正确", 401);
        if (String(b.new_password || "").length < 6) return fail("新密码至少6位");
        const salt = randHex(16);
        await db.prepare("UPDATE dengta_users SET pass_hash=?,salt=? WHERE id=?")
          .bind(await hashPassword(String(b.new_password), salt), salt, user.id).run();
        return json({ ok: true });
      }
      if (path === "/api/my" && req.method === "GET") {
        const page = await myPage(db, user.id);
        if (!page) return json({ ok: true, user: publicUser(user), page: null, links: [], posts: [], stats: null });
        const links = (await db.prepare("SELECT * FROM dengta_links WHERE page_id=? ORDER BY sort,id").bind(page.id).all()).results;
        const posts = (await db.prepare("SELECT * FROM dengta_posts WHERE page_id=? ORDER BY created_at DESC").bind(page.id).all()).results;
        return json({ ok: true, user: publicUser(user), page, links, posts,
          stats: { views: page.views, clicks: links.reduce((s, l) => s + l.clicks, 0),
                   post_views: posts.reduce((s, p) => s + p.views, 0) } });
      }
      // ---- 社区发话题/回复 ----
      if (path === "/api/topics" && req.method === "POST") {
        const b = await bodyJson(req);
        const title = String(b.title || "").trim().slice(0, 80);
        const text = String(b.body || "").trim().slice(0, 5000);
        if (!title || !text) return fail("话题标题和内容都要填写");
        const now = Date.now();
        const r = await db.prepare(
          "INSERT INTO dengta_topics(user_id,title,body,created_at,updated_at) VALUES(?,?,?,?,?)")
          .bind(user.id, title, text, now, now).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      const replyMatch = path.match(/^\/api\/topics\/(\d+)\/replies$/);
      if (replyMatch && req.method === "POST") {
        const topic = await db.prepare("SELECT id FROM dengta_topics WHERE id=?")
          .bind(Number(replyMatch[1])).first();
        if (!topic) return fail("话题不存在", 404);
        const b = await bodyJson(req);
        const text = String(b.body || "").trim().slice(0, 2000);
        if (!text) return fail("回复内容不能为空");
        const now = Date.now();
        const r = await db.prepare(
          "INSERT INTO dengta_replies(topic_id,user_id,body,created_at) VALUES(?,?,?,?)")
          .bind(topic.id, user.id, text, now).run();
        await db.prepare("UPDATE dengta_topics SET updated_at=? WHERE id=?").bind(now, topic.id).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      // ---- 商城上架/下单意向（未接支付，不假装付款） ----
      if (path === "/api/products" && req.method === "POST") {
        const b = await bodyJson(req);
        const name = String(b.name || "").trim().slice(0, 60);
        const price = Number(b.price);
        if (!name) return fail("请填写商品名称");
        if (!Number.isFinite(price) || price <= 0 || price > 1000000) return fail("价格要填大于0的数字（元）");
        const cents = Math.round(price * 100);
        if (cents < 1) return fail("价格至少0.01元");
        const r = await db.prepare(
          "INSERT INTO dengta_products(user_id,name,price_cents,descr,created_at) VALUES(?,?,?,?,?)")
          .bind(user.id, name, cents, String(b.descr || "").trim().slice(0, 1000), Date.now()).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      const orderMatch = path.match(/^\/api\/products\/(\d+)\/order$/);
      if (orderMatch && req.method === "POST") {
        const product = await db.prepare("SELECT * FROM dengta_products WHERE id=? AND status=1")
          .bind(Number(orderMatch[1])).first();
        if (!product) return fail("商品不存在或已下架", 404);
        if (product.user_id === user.id) return fail("不能下单自己的商品");
        const r = await db.prepare(
          `INSERT INTO dengta_orders(product_id,buyer_id,seller_id,product_name,price_cents,status,created_at)
           VALUES(?,?,?,?,?,'pending_unpaid',?)`)
          .bind(product.id, user.id, product.user_id, product.name, product.price_cents, Date.now()).run();
        return json({ ok: true, id: r.meta.last_row_id, paid: false, status: "pending_unpaid",
          message: "下单意向已记录。商城尚未接支付，没有付款、不会扣款；请与卖家联系确认后再交易。" });
      }
      if (path === "/api/orders" && req.method === "GET") {
        const bought = (await db.prepare(
          `SELECT o.id,o.product_name,o.price_cents,o.status,o.created_at,u.name AS seller
           FROM dengta_orders o JOIN dengta_users u ON u.id=o.seller_id
           WHERE o.buyer_id=? ORDER BY o.id DESC LIMIT 50`).bind(user.id).all()).results;
        const sales = (await db.prepare(
          `SELECT o.id,o.product_name,o.price_cents,o.status,o.created_at,u.name AS buyer
           FROM dengta_orders o JOIN dengta_users u ON u.id=o.buyer_id
           WHERE o.seller_id=? ORDER BY o.id DESC LIMIT 50`).bind(user.id).all()).results;
        return json({ ok: true, orders: bought, sales,
                      note: "全部为意向单（未支付），商城尚未接支付。" });
      }
      // ---- 每日签到 + 积分等级 ----
      if (path === "/api/checkin" && req.method === "POST") {
        const day = todayKey(), now = Date.now();
        const done = await db.prepare("SELECT day FROM dengta_checkins WHERE user_id=? AND day=?")
          .bind(user.id, day).first();
        if (done) return json({ ok: false, already: true,
          error: "今天已经签到过了，明天再来", me: await memberInfo(db, user) }, 409);
        await db.prepare("INSERT INTO dengta_checkins(user_id,day,points,created_at) VALUES(?,?,?,?)")
          .bind(user.id, day, CHECKIN_POINTS, now).run();
        await db.prepare(
          `INSERT INTO dengta_points(user_id,points,updated_at) VALUES(?,?,?)
           ON CONFLICT(user_id) DO UPDATE SET points=points+excluded.points,updated_at=excluded.updated_at`)
          .bind(user.id, CHECKIN_POINTS, now).run();
        return json({ ok: true, gained: CHECKIN_POINTS, me: await memberInfo(db, user) });
      }
      if (path === "/api/points" && req.method === "GET")
        return json({ ok: true, me: await memberInfo(db, user) });
      if (path === "/api/page" && req.method === "PUT") {
        const b = await bodyJson(req);
        const slug = String(b.slug || "").trim().toLowerCase();
        const title = String(b.title || "").trim().slice(0, 60);
        if (!validSlug(slug)) return fail("网址只能用小写字母数字和连字符，3-30位，且不能用保留词");
        if (!title) return fail("请填写主页标题");
        const theme = THEMES[b.theme] ? b.theme : "深海金";
        const taken = await db.prepare("SELECT id FROM dengta_pages WHERE slug=? AND user_id<>?").bind(slug, user.id).first();
        if (taken) return fail("这个网址已被别人占用，换一个试试");
        const now = Date.now(), published = b.published === false ? 0 : 1;
        const exist = await myPage(db, user.id);
        if (exist) {
          await db.prepare(`UPDATE dengta_pages SET slug=?,title=?,subtitle=?,intro=?,theme=?,published=?,updated_at=? WHERE id=?`)
            .bind(slug, title, String(b.subtitle || "").slice(0, 120), String(b.intro || "").slice(0, 2000),
                  theme, published, now, exist.id).run();
        } else {
          await db.prepare(`INSERT INTO dengta_pages(user_id,slug,title,subtitle,intro,theme,published,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?)`)
            .bind(user.id, slug, title, String(b.subtitle || "").slice(0, 120), String(b.intro || "").slice(0, 2000),
                  theme, published, now, now).run();
        }
        return json({ ok: true, page: await myPage(db, user.id) });
      }
      const page = await myPage(db, user.id);
      if (path === "/api/links" && req.method === "POST") {
        if (!page) return fail("先保存你的主页，再加链接");
        const b = await bodyJson(req);
        const title = String(b.title || "").trim().slice(0, 60), linkUrl = String(b.url || "").trim();
        if (!title) return fail("请填写链接标题");
        if (!validHttps(linkUrl)) return fail("链接必须是 https:// 开头的安全网址");
        const max = await db.prepare("SELECT COALESCE(MAX(sort),0) AS m FROM dengta_links WHERE page_id=?").bind(page.id).first();
        const r = await db.prepare("INSERT INTO dengta_links(page_id,title,url,note,sort,enabled) VALUES(?,?,?,?,?,1)")
          .bind(page.id, title, linkUrl, String(b.note || "").slice(0, 100), (max?.m || 0) + 1).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      const linkMatch = path.match(/^\/api\/links\/(\d+)(\/move)?$/);
      if (linkMatch && page) {
        const id = Number(linkMatch[1]);
        const link = await db.prepare("SELECT * FROM dengta_links WHERE id=? AND page_id=?").bind(id, page.id).first();
        if (!link) return fail("链接不存在", 404);
        if (linkMatch[2] && req.method === "POST") {
          const b = await bodyJson(req); const dir = b.dir === "up" ? -1 : 1;
          const other = await db.prepare(
            `SELECT * FROM dengta_links WHERE page_id=? AND sort ${dir < 0 ? "<" : ">"} ?
             ORDER BY sort ${dir < 0 ? "DESC" : "ASC"} LIMIT 1`).bind(page.id, link.sort).first();
          if (other) {
            await db.prepare("UPDATE dengta_links SET sort=? WHERE id=?").bind(other.sort, link.id).run();
            await db.prepare("UPDATE dengta_links SET sort=? WHERE id=?").bind(link.sort, other.id).run();
          }
          return json({ ok: true });
        }
        if (req.method === "PUT") {
          const b = await bodyJson(req);
          const title = String(b.title ?? link.title).trim().slice(0, 60);
          const linkUrl = String(b.url ?? link.url).trim();
          if (!title || !validHttps(linkUrl)) return fail("标题不能为空，链接必须是 https:// 开头");
          await db.prepare("UPDATE dengta_links SET title=?,url=?,note=?,enabled=? WHERE id=?")
            .bind(title, linkUrl, String(b.note ?? link.note).slice(0, 100), b.enabled === false ? 0 : 1, id).run();
          return json({ ok: true });
        }
        if (req.method === "DELETE") {
          await db.prepare("DELETE FROM dengta_links WHERE id=?").bind(id).run();
          return json({ ok: true });
        }
      }
      if (path === "/api/posts" && req.method === "POST") {
        if (!page) return fail("先保存你的主页，再写文章");
        const b = await bodyJson(req);
        const title = String(b.title || "").trim().slice(0, 100), text = String(b.body || "").trim().slice(0, 20000);
        if (!title || !text) return fail("文章标题和正文都要填写");
        const now = Date.now();
        const r = await db.prepare(`INSERT INTO dengta_posts(page_id,title,body,published,created_at,updated_at)
          VALUES(?,?,?,?,?,?)`).bind(page.id, title, text, b.published === false ? 0 : 1, now, now).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      const postMatch = path.match(/^\/api\/posts\/(\d+)$/);
      if (postMatch && page) {
        const id = Number(postMatch[1]);
        const post = await db.prepare("SELECT * FROM dengta_posts WHERE id=? AND page_id=?").bind(id, page.id).first();
        if (!post) return fail("文章不存在", 404);
        if (req.method === "PUT") {
          const b = await bodyJson(req);
          const title = String(b.title ?? post.title).trim().slice(0, 100);
          const text = String(b.body ?? post.body).trim().slice(0, 20000);
          if (!title || !text) return fail("文章标题和正文都要填写");
          await db.prepare("UPDATE dengta_posts SET title=?,body=?,published=?,updated_at=? WHERE id=?")
            .bind(title, text, b.published === false ? 0 : 1, Date.now(), id).run();
          return json({ ok: true });
        }
        if (req.method === "DELETE") {
          await db.prepare("DELETE FROM dengta_posts WHERE id=?").bind(id).run();
          return json({ ok: true });
        }
      }
      return fail("接口不存在", 404);
    }
    return new Response("页面不存在", { status: 404 });
  },
};

const APP_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>NovaGate 新星智门 · 新星开智门，万象汇一页</title><meta name="description" content="NovaGate 新星智门综合建站：个人、商家、生活、学习、娱乐、资讯、服务，一页汇聚你的链接与文章。"><link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20viewBox%3D%220%200%20128%20128%22%20role%3D%22img%22%20aria-label%3D%22NovaGate%20%E6%96%B0%E6%98%9F%E6%99%BA%E9%97%A8%E6%A0%87%E5%BF%97%22%3E%0A%3Cdefs%3E%3ClinearGradient%20id%3D%22g%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%2302040f%22/%3E%3Cstop%20offset%3D%22.55%22%20stop-color%3D%22%230a1e4a%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23123a7d%22/%3E%3C/linearGradient%3E%0A%3CradialGradient%20id%3D%22halo%22%20cx%3D%22.5%22%20cy%3D%22.5%22%20r%3D%22.5%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23ffffff%22%20stop-opacity%3D%22.95%22/%3E%3Cstop%20offset%3D%22.3%22%20stop-color%3D%22%237dd3fc%22%20stop-opacity%3D%22.6%22/%3E%3Cstop%20offset%3D%22.65%22%20stop-color%3D%22%23f2a93b%22%20stop-opacity%3D%22.28%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23f2a93b%22%20stop-opacity%3D%220%22/%3E%3C/radialGradient%3E%0A%3ClinearGradient%20id%3D%22gold%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23fff7cc%22/%3E%3Cstop%20offset%3D%22.5%22%20stop-color%3D%22%23f2c14e%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23d97706%22/%3E%3C/linearGradient%3E%0A%3ClinearGradient%20id%3D%22nova%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23ffffff%22/%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23bae6fd%22/%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23f2a93b%22/%3E%3C/linearGradient%3E%3C/defs%3E%0A%3Crect%20x%3D%224%22%20y%3D%224%22%20width%3D%22120%22%20height%3D%22120%22%20rx%3D%2230%22%20fill%3D%22url%28%23g%29%22/%3E%0A%3Ccircle%20cx%3D%2224%22%20cy%3D%2226%22%20r%3D%222%22%20fill%3D%22%23fff%22/%3E%3Ccircle%20cx%3D%22104%22%20cy%3D%2222%22%20r%3D%222.4%22%20fill%3D%22%23fff%22/%3E%3Ccircle%20cx%3D%22112%22%20cy%3D%2258%22%20r%3D%221.8%22%20fill%3D%22%23bae6fd%22/%3E%3Ccircle%20cx%3D%2216%22%20cy%3D%2266%22%20r%3D%221.8%22%20fill%3D%22%23bae6fd%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%2244%22%20fill%3D%22url%28%23halo%29%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%2240%22%20fill%3D%22none%22%20stroke%3D%22url%28%23gold%29%22%20stroke-width%3D%227%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%2240%22%20fill%3D%22none%22%20stroke%3D%22%237dd3fc%22%20stroke-width%3D%222.5%22%20stroke-dasharray%3D%2210%2014%22%20opacity%3D%22.9%22/%3E%0A%3Cpath%20d%3D%22M64%2018%20L72%2048%20L102%2056%20L72%2064%20L64%2094%20L56%2064%20L26%2056%20L56%2048%20Z%22%20fill%3D%22url%28%23nova%29%22/%3E%0A%3Ccircle%20cx%3D%2264%22%20cy%3D%2256%22%20r%3D%228%22%20fill%3D%22%23ffffff%22/%3E%0A%3Cpath%20d%3D%22M30%20116%20C30%20102%2044%2096%2064%2096%20C84%2096%2098%20102%2098%20116%22%20fill%3D%22none%22%20stroke%3D%22url%28%23gold%29%22%20stroke-width%3D%228%22%20stroke-linecap%3D%22round%22/%3E%0A%3Cpath%20d%3D%22M18%20116%20H110%22%20stroke%3D%22%237dd3fc%22%20stroke-width%3D%225%22%20stroke-linecap%3D%22round%22/%3E%0A%3C/svg%3E">
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;background:#f2f5f9;color:#1d2a38;font-size:19px;line-height:1.6}
a{color:#0b5fa5;text-decoration:none}a:hover{color:#d97706}
.sitehead{position:sticky;top:0;z-index:20;background:rgba(255,255,255,.96);border-bottom:1px solid #e3eaf2;box-shadow:0 2px 14px rgba(15,45,80,.06)}
.sitehead-in{max-width:1180px;margin:0 auto;padding:10px 16px;display:flex;align-items:center;gap:18px}
.brand{display:flex;align-items:center;gap:12px;flex:0 0 auto}.logo{width:52px;height:52px;flex:0 0 52px}.logo svg{width:100%;height:100%;display:block;border-radius:14px}
.brand h1{font-size:25px;margin:0;line-height:1.15;color:#0b2a4a;white-space:nowrap}.gold{color:#d97706}.en{letter-spacing:3px;font-size:11px;color:#0e7490;font-weight:800}
.headnav{display:flex;gap:4px;overflow:auto;flex:1;scrollbar-width:none}.headnav::-webkit-scrollbar{display:none}
.headnav a{flex:0 0 auto;color:#24384d;font-weight:700;font-size:19px;padding:9px 13px;border-radius:10px}.headnav a:hover{background:#eef4fb;color:#0b5fa5}
.headauth{display:flex;gap:8px;flex:0 0 auto}.headauth button{margin:0;padding:10px 18px;font-size:18px;border-radius:999px}
main{max-width:1180px;margin:0 auto;padding:18px 16px 60px}
.sub{color:#5a6b7c;font-size:18px}.msg{white-space:pre-wrap;color:#b45309;font-size:18px;min-height:8px}
.card{background:#fff;border:1px solid #e3eaf2;border-radius:16px;padding:20px;margin:16px 0;box-shadow:0 3px 14px rgba(15,45,80,.05)}
label{display:block;font-size:17px;margin:12px 0 4px;color:#42566b}
input,textarea,select{width:100%;font-size:19px;padding:13px;border-radius:12px;border:1px solid #c3d2e2;background:#fff;color:#12263a}textarea{min-height:100px}
button{font-size:20px;font-weight:700;padding:13px 20px;border:0;border-radius:12px;background:linear-gradient(135deg,#f2c14e,#e8930c);color:#3a2403;cursor:pointer;margin:8px 6px 8px 0}
button.ghost{background:#fff;color:#0b5fa5;border:2px solid #bcd3ea}button.small{font-size:17px;padding:9px 14px}
.row{display:flex;gap:10px;flex-wrap:wrap}.row>*{flex:1}.row button{flex:0 0 auto}
nav#nav{position:fixed;left:0;right:0;bottom:0;background:#0b2a4a;display:flex;z-index:20}
nav#nav button{flex:1;background:none;color:#fff;border-radius:0;margin:0;padding:15px 2px;font-size:18px}nav#nav button.on{color:#f2c14e}
.item{border-top:1px solid #e8eef5;padding:13px 0}.item:first-child{border-top:0}.item b{font-size:21px;color:#16283c}
.muted{color:#71839a;font-size:16px}.sect{margin:30px 0 4px;display:flex;align-items:center;gap:12px}
.sect h2{font-size:27px;margin:0;color:#0b2a4a}.sect:before{content:"";width:6px;height:28px;border-radius:3px;background:linear-gradient(#f2c14e,#e8930c)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.cat{background:#fff;border:1px solid #e3eaf2;border-radius:16px;padding:18px;font-size:23px;font-weight:800;color:#16283c;text-align:left;margin:0;box-shadow:0 3px 12px rgba(15,45,80,.05)}
.cat i{display:inline-flex;align-items:center;justify-content:center;width:46px;height:46px;border-radius:14px;background:linear-gradient(135deg,#0b2a4a,#155e9c);color:#f2c14e;font-style:normal;font-size:22px;margin-bottom:8px}
.cat span{display:block;font-size:16px;font-weight:400;color:#71839a;margin-top:4px}
.plat{background:#f7fafd;border:1px solid #e3eaf2;border-radius:14px;text-align:center;font-size:19px;font-weight:700;padding:15px 6px;color:#24384d}
.plat i{display:block;font-style:normal;font-size:24px;color:#0b5fa5;margin-bottom:2px}
.portal{display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:22px;align-items:start}
.carousel{position:relative;border-radius:20px;overflow:hidden;min-height:300px;color:#fff;box-shadow:0 10px 30px rgba(11,42,74,.25)}
.slide{position:absolute;inset:0;padding:42px 38px;opacity:0;transition:opacity .7s;display:flex;flex-direction:column;justify-content:center}
.slide.on{opacity:1;position:relative}
.slide h2{font-size:42px;margin:8px 0;line-height:1.2}.slide p{font-size:20px;opacity:.94;max-width:560px;margin:6px 0 16px}
.badge{display:inline-block;background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.45);padding:5px 14px;border-radius:999px;font-size:16px;font-weight:700;width:fit-content}
.dots{position:absolute;right:20px;bottom:16px;display:flex;gap:8px;z-index:2}.dots button{width:12px;height:12px;border-radius:50%;padding:0;margin:0;background:rgba(255,255,255,.45)}.dots button.on{background:#f2c14e}
.searchbar{display:flex;gap:10px;background:#fff;border:1px solid #e3eaf2;border-radius:16px;padding:14px;margin:16px 0;box-shadow:0 3px 14px rgba(15,45,80,.05)}
.searchbar input{border:0;background:#f2f6fb}.searchbar button{margin:0;flex:0 0 auto;padding:13px 30px}
.chips{display:flex;gap:9px;overflow:auto;padding:2px 0 8px;scrollbar-width:none}.chips::-webkit-scrollbar{display:none}
.chips button{flex:0 0 auto;margin:0;background:#fff;color:#24384d;border:1px solid #d7e3ef;border-radius:999px;padding:9px 20px;font-size:18px}
.chips button:hover{border-color:#f2c14e;color:#b45309}
.artgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:16px}
.art{background:#fff;border:1px solid #e3eaf2;border-radius:16px;overflow:hidden;box-shadow:0 3px 14px rgba(15,45,80,.05)}
.art .cover{height:130px;display:flex;align-items:center;justify-content:center;font-size:52px;font-weight:900;color:rgba(255,255,255,.92)}
.art .body{padding:16px}.art b{font-size:21px;color:#16283c;line-height:1.4}
.empty{border:2px dashed #cfdeee;border-radius:16px;padding:34px 20px;text-align:center;background:#fbfdff;color:#5a6b7c}
.empty .big{font-size:44px}.empty b{display:block;font-size:22px;color:#24384d;margin:6px 0}
.side .card{margin:0 0 16px}.side h3{margin:0 0 10px;font-size:22px;color:#0b2a4a}
.hotitem{display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-top:1px solid #eef3f8}.hotitem:first-of-type{border-top:0}
.hotitem .no{flex:0 0 30px;height:30px;border-radius:9px;background:#eef4fb;color:#0b5fa5;font-weight:900;text-align:center;line-height:30px}
.hotitem:nth-child(2) .no,.hotitem:nth-child(3) .no,.hotitem:nth-child(4) .no{background:linear-gradient(135deg,#f2c14e,#e8930c);color:#fff}
.stat{display:flex;gap:10px}.stat div{flex:1;text-align:center;background:#f7fafd;border:1px solid #e8eef5;border-radius:14px;padding:12px 4px;color:#5a6b7c;font-size:15px}
.stat b{display:block;font-size:30px;color:#0b2a4a}
.quick{display:grid;grid-template-columns:1fr 1fr;gap:10px}.quick a{background:#f7fafd;border:1px solid #e8eef5;border-radius:13px;padding:13px;font-weight:800;color:#16283c;font-size:18px}
.quick a span{display:block;font-weight:400;font-size:14px;color:#71839a}
.tpl{border-radius:18px;padding:20px;color:#fff;min-height:160px}.tpl b{font-size:26px}
.plugin{background:#fff;border:1px solid #e3eaf2;border-radius:16px;padding:18px}.plugin b{font-size:23px;color:#16283c}
.onbtn{background:#16a34a!important;color:#fff!important}
.widgets{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:16px 0}
.widget{background:#fff;border:1px solid #e3eaf2;border-radius:15px;padding:16px;color:#5a6b7c}.widget b{font-size:24px;color:#0b2a4a}
footer.sitefoot{background:#0b1e33;color:#b9c9da;margin-top:44px}
.foot-in{max-width:1180px;margin:0 auto;padding:38px 16px 26px;display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:26px}
.foot-in h4{color:#fff;font-size:20px;margin:0 0 12px}.foot-in a{display:block;color:#b9c9da;padding:5px 0;font-size:17px}.foot-in a:hover{color:#f2c14e}
.footbar{border-top:1px solid rgba(255,255,255,.14);text-align:center;padding:16px;font-size:15px;color:#8fa6bc}
@media(max-width:900px){.portal{grid-template-columns:1fr}.foot-in{grid-template-columns:1fr 1fr}.slide h2{font-size:32px}.slide{padding:30px 22px}.carousel{min-height:260px}}
@media(max-width:640px){body{font-size:19px}.brand h1{font-size:20px}.logo{width:44px;height:44px;flex-basis:44px}.headnav{display:none}.headauth button{padding:8px 13px;font-size:16px}.grid{grid-template-columns:1fr 1fr}.artgrid{grid-template-columns:1fr}main{padding:12px 12px 50px}}
</style></head><body>
<header class="sitehead"><div class="sitehead-in">
<a class="brand" href="/" onclick="homeView();return false"><span class="logo" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="NovaGate 新星智门标志"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#02040f"/><stop offset=".55" stop-color="#0a1e4a"/><stop offset="1" stop-color="#123a7d"/></linearGradient><radialGradient id="halo" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".3" stop-color="#7dd3fc" stop-opacity=".6"/><stop offset=".65" stop-color="#f2a93b" stop-opacity=".28"/><stop offset="1" stop-color="#f2a93b" stop-opacity="0"/></radialGradient><linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff7cc"/><stop offset=".5" stop-color="#f2c14e"/><stop offset="1" stop-color="#d97706"/></linearGradient><linearGradient id="nova" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#bae6fd"/><stop offset="1" stop-color="#f2a93b"/></linearGradient></defs><rect x="4" y="4" width="120" height="120" rx="30" fill="url(#g)"/><circle cx="24" cy="26" r="2" fill="#fff"/><circle cx="104" cy="22" r="2.4" fill="#fff"/><circle cx="112" cy="58" r="1.8" fill="#bae6fd"/><circle cx="16" cy="66" r="1.8" fill="#bae6fd"/><circle cx="64" cy="56" r="44" fill="url(#halo)"/><circle cx="64" cy="56" r="40" fill="none" stroke="url(#gold)" stroke-width="7"/><circle cx="64" cy="56" r="40" fill="none" stroke="#7dd3fc" stroke-width="2.5" stroke-dasharray="10 14" opacity=".9"/><path d="M64 18 L72 48 L102 56 L72 64 L64 94 L56 64 L26 56 L56 48 Z" fill="url(#nova)"/><circle cx="64" cy="56" r="8" fill="#ffffff"/><path d="M30 116 C30 102 44 96 64 96 C84 96 98 102 98 116" fill="none" stroke="url(#gold)" stroke-width="8" stroke-linecap="round"/><path d="M18 116 H110" stroke="#7dd3fc" stroke-width="5" stroke-linecap="round"/></svg></span><span><h1>NovaGate <span class="gold">新星智门</span></h1><span class="en">NOVAGATE</span></span></a>
<nav class="headnav"><a href="#articles">文章</a><a href="#community">社区</a><a href="#shop">商城</a><a href="#member">VIP会员</a><a href="#cats">分类</a><a href="#templates">模板</a><a href="#plugins">插件</a><a href="#settings">设置</a></nav>
<div class="headauth"><button class="ghost" onclick="goLogin()">登录</button><button onclick="authView('register')">注册</button></div>
</div></header>
<main>
<div id="msg" class="msg"></div><div id="view"></div>
</main>
<footer class="sitefoot"><div class="foot-in">
<div><h4>NovaGate 新星智门</h4><p>新星开智门，万象汇一页。综合门户：文章、社区、商城、会员、个人主页与商家名片，一页汇聚你的全部世界。</p></div>
<div><h4>逛一逛</h4><a href="#articles">文章资讯</a><a href="#community">社区论坛</a><a href="#shop">商城</a><a href="#member">VIP会员</a></div>
<div><h4>建站</h4><a href="#templates">整套模板</a><a href="#plugins">插件市场</a><a href="#cats">综合分类</a><a href="#settings">主题设置</a></div>
<div><h4>账号</h4><a href="#login">登录</a><a href="javascript:;" onclick="authView('register')">注册新账号</a><a href="javascript:;" onclick="authView('reset')">找回密码</a></div>
</div><div class="footbar">NovaGate 新星智门 · © song · 原创门户，架构蒸馏 Glance / Homepage / Dashy / Homarr，只学板块不复制代码品牌</div></footer>
<nav id="nav" style="display:none">
<button data-t="home" class="on">我的主页</button><button data-t="links">链接</button>
<button data-t="posts">文章</button><button data-t="discover">发现</button><button data-t="account">账号</button>
</nav>
<script>
var store={get:function(k){try{return localStorage.getItem(k)}catch(e){return null}},
set:function(k,v){try{localStorage.setItem(k,v)}catch(e){}},del:function(k){try{localStorage.removeItem(k)}catch(e){}}};
var token=store.get("dengta_token")||"", me=null, data=null, tab="home";
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){
return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function say(t){document.getElementById("msg").textContent=t||""}
async function api(path,opt){opt=opt||{};opt.headers=opt.headers||{};
if(token)opt.headers.authorization="Bearer "+token;
if(opt.body){opt.headers["content-type"]="application/json";opt.body=JSON.stringify(opt.body)}
var r=await fetch(path,opt);var d=await r.json().catch(function(){return{}});
if(!d.ok)throw new Error(d.error||"出错了，请重试");return d}
function v(html){document.getElementById("view").innerHTML=html}

function platformGrid(){var ps=[["github","GitHub","G"],["google","Google","G"],["wechat","微信","微"],["douyin","抖音","抖"],["qq","QQ","Q"],["weibo","微博","博"],["x","X","X"],["facebook","Facebook","f"],["xiaohongshu","小红书","红"],["xigua","西瓜视频","瓜"]];
return '<div class="sect"><h2>各大平台登录</h2></div><div class="card"><div class="grid">'+ps.map(function(x){return '<a class="plat" href="/api/auth/oauth/'+x[0]+'"><i>'+x[2]+'</i>'+x[1]+'</a>'}).join("")+'</div><p class="muted">配置免费永久密钥的平台真跳转登录；未开通的点开如实提示待开通，不假登录。手机号、邮箱也能直接登录。</p></div>'}

function tplSection(){var t=[["深海金","#0b2a4a","#f2c14e","大气科技 · 商家个人"],["葡萄紫","#3b2a5d","#e3c8ff","时尚娱乐 · 创作者"],["湖水青","#0f4c4c","#a7e8e0","清新生活 · 服务"],["砖红暖","#6d2b23","#ffd9a0","温暖餐饮 · 店铺"],["橄榄绿","#2f4a2a","#d9e6a3","自然健康 · 农产"],["米白简","#f5efe2","#8a5a1e","简约名片 · 办公"]];
return '<div class="sect" id="templates"><h2>整套模板</h2></div><div class="grid">'+t.map(function(x){return '<div class="tpl" style="background:linear-gradient(145deg,'+x[1]+',#071d33)"><b style="color:'+x[2]+'">'+x[0]+'</b><p>'+x[3]+'</p><button class="small" onclick="applyTpl(\\''+x[0]+'\\',\\''+x[1]+'\\')">使用模板</button></div>'}).join("")+'</div><p class="muted">模板含首页、分类、链接、文章、主题整套板块；登录后保存到你的主页。</p>'}
function applyTpl(n,bg){document.body.style.background=bg;store.set("nova_tpl",n);say("已切换模板："+n+"，登录后在我的主页保存主题")}
var PLUGINS=[["clock","实时时钟","大字体时钟日期"],["calendar","日历","本月日历"],["todo","待办清单","本地保存待办"],["notes","备忘录","本地保存笔记"],["calc","计算器","快速计算"],["quote","每日一句","综合励志语"],["weather","天气入口","查全国天气"],["countdown","倒计时","重要日子倒数"]];
function installed(){try{return JSON.parse(store.get("nova_plugins")||'["clock","todo"]')}catch(e){return["clock"]}}
function pluginSection(){var ins=installed();
return '<div class="sect" id="plugins"><h2>插件市场 · 小部件</h2></div><div id="widgets">'+ins.map(widgetHtml).join("")+'</div><div class="grid">'+PLUGINS.map(function(x){var on=ins.indexOf(x[0])>=0;return '<div class="plugin"><b>'+x[1]+'</b><p class="muted">'+x[2]+'</p><button class="small '+(on?"onbtn":"")+'" onclick="togglePlugin(\\''+x[0]+'\\')">'+(on?"已安装 · 卸载":"安装插件")+'</button></div>'}).join("")+'</div>'}
function togglePlugin(id){var ins=installed();var i=ins.indexOf(id);if(i>=0)ins.splice(i,1);else ins.push(id);store.set("nova_plugins",JSON.stringify(ins));homeView().then(function(){document.getElementById("plugins").scrollIntoView()})}
function widgetHtml(id){var now=new Date();
if(id==="clock")return '<div class="card"><h2 id="clk">'+now.toLocaleTimeString("zh-CN")+'</h2><p>'+now.toLocaleDateString("zh-CN",{weekday:"long",year:"numeric",month:"long",day:"numeric"})+'</p></div>';
if(id==="calendar"){var y=now.getFullYear(),m=now.getMonth(),first=new Date(y,m,1).getDay(),days=new Date(y,m+1,0).getDate(),h='<div class="card"><h2>'+y+'年'+(m+1)+'月</h2><div class="grid" style="grid-template-columns:repeat(7,1fr);text-align:center">';for(var i=0;i<first;i++)h+='<span></span>';for(var d=1;d<=days;d++)h+='<span style="'+(d===now.getDate()?"background:#f2c14e;color:#071d33;border-radius:50%;font-weight:900":"")+'">'+d+'</span>';return h+'</div></div>'}
if(id==="todo")return '<div class="card"><h2>待办清单</h2><p class="muted">今日待办 · 写下来逐件完成，本机保存</p><div class="row"><input id="todoIn" title="待办标题" aria-label="待办标题" placeholder="写一件要做的事"><button onclick="addTodo()">添加</button></div><div id="todoList">'+todoHtml()+'</div></div>';
if(id==="notes")return '<div class="card"><h2>备忘录</h2><textarea id="noteTx" placeholder="随手记，自动保存在本机" oninput="store.set(\\'nova_note\\',this.value)">'+esc(store.get("nova_note")||"")+'</textarea></div>';
if(id==="calc")return '<div class="card"><h2>计算器</h2><div class="row"><input id="calcIn" placeholder="如 128*36+50"><button onclick="doCalc()">计算</button></div><h2 id="calcOut"></h2></div>';
if(id==="quote"){var q=["一扇智门，汇聚全部世界。","今天也要向前一步。","把重要的事，放在一页里。","综合万象，连接你我。"];return '<div class="card"><h2>每日一句</h2><p style="font-size:26px">'+q[now.getDate()%q.length]+'</p></div>'}
if(id==="weather")return '<div class="card"><h2>天气</h2><a href="https://www.weather.com.cn/" target="_blank" rel="noopener">打开天气预报查全国城市 →</a></div>';
if(id==="countdown"){var end=new Date(now.getFullYear(),11,31);var left=Math.ceil((end-now)/864e5);return '<div class="card"><h2>倒计时</h2><p style="font-size:28px">距今年结束还有 <b class="gold">'+left+'</b> 天</p></div>'}
return ""}
function todoHtml(){var t=[];try{t=JSON.parse(store.get("nova_todo")||"[]")}catch(e){}return t.length?t.map(function(x,i){return '<div class="item"><b>'+esc(x)+'</b> <button class="small ghost" onclick="delTodo('+i+')">完成</button></div>'}).join(""):'<p class="muted">暂无待办</p>'}
function addTodo(){var v=val("todoIn");if(!v)return;var t=[];try{t=JSON.parse(store.get("nova_todo")||"[]")}catch(e){}t.push(v);store.set("nova_todo",JSON.stringify(t));document.getElementById("todoList").innerHTML=todoHtml()}
function delTodo(i){var t=JSON.parse(store.get("nova_todo")||"[]");t.splice(i,1);store.set("nova_todo",JSON.stringify(t));document.getElementById("todoList").innerHTML=todoHtml()}
function doCalc(){try{var v=val("calcIn");if(!/^[0-9+*/.() -]+$/.test(v))throw 0;document.getElementById("calcOut").textContent="= "+Function("return ("+v+")")()}catch(e){document.getElementById("calcOut").textContent="算式不对"}}
function settingsSection(){return '<div class="sect" id="settings"><h2>设置 · 主题设置</h2></div><div class="card"><p>字体大小</p><button onclick="setFont(19)">标准</button><button onclick="setFont(21)">大字体</button><button onclick="setFont(24)">特大</button><p>当前模板：'+esc(store.get("nova_tpl")||"深海金")+'</p><p class="muted">模板、插件、字体都在本机保存，刷新不丢失。</p></div>'}
function setFont(n){document.body.style.fontSize=n+"px";store.set("nova_font",n);say("字体已调为 "+n)}

function goLogin(){var e=document.getElementById("login");if(e){e.scrollIntoView({behavior:"smooth"})}else{authView("login")}}
var slideTimer=null;
function showSlide(n){var sl=document.querySelectorAll(".slide"),dt=document.querySelectorAll(".dots button");if(!sl.length)return;n=((n%sl.length)+sl.length)%sl.length;sl.forEach(function(x,i){x.classList.toggle("on",i===n)});dt.forEach(function(x,i){x.classList.toggle("on",i===n)});window._slide=n}
function startCarousel(){if(slideTimer)clearInterval(slideTimer);window._slide=0;slideTimer=setInterval(function(){if(document.querySelector(".slide"))showSlide((window._slide||0)+1)},4500)}
function emptyBox(icon,title,desc,btn){return '<div class="empty"><div class="big">'+icon+'</div><b>'+title+'</b><p>'+desc+'</p>'+(btn||"")+'</div>'}
var COVERS=["linear-gradient(135deg,#0b2a4a,#155e9c)","linear-gradient(135deg,#7c3aed,#db2777)","linear-gradient(135deg,#0f766e,#22c55e)","linear-gradient(135deg,#b45309,#f59e0b)","linear-gradient(135deg,#be123c,#f97316)","linear-gradient(135deg,#1d4ed8,#06b6d4)"];
function artCard(x,i){return '<div class="art"><a href="/p/'+esc(x.slug)+'/a/'+x.id+'"><div class="cover" style="background:'+COVERS[i%COVERS.length]+'">'+esc(String(x.title||"文").slice(0,1))+'</div></a><div class="body"><a href="/p/'+esc(x.slug)+'/a/'+x.id+'"><b>'+esc(x.title)+'</b></a><div class="muted">'+esc(x.page_title)+' · 阅读 '+x.views+'</div></div></div>'}
function needLogin(action){if(token)return false;say("请先登录再"+action+"，登录入口在页面下方。");var e=document.getElementById("login");if(e)e.scrollIntoView();return true}
function yuan(c){return "¥"+(c/100).toFixed(2)}
function communitySection(){return '<div class="sect" id="community"><h2>社区论坛</h2></div><div class="card"><div id="topicList">加载最新话题…</div><div id="topicDetail"></div><label>发新话题（登录后）</label><input id="topicTitle" placeholder="话题标题"><textarea id="topicBody" placeholder="说说你的想法、问题或分享"></textarea><button onclick="postTopic()">发布话题</button></div>'}
function shopSection(){return '<div class="sect" id="shop"><h2>商城</h2></div><div class="card"><p class="muted">商城尚未接支付：下单只是意向单，不会扣款，请与卖家联系确认后再交易。</p><div id="productList">加载商品…</div><div id="orderList"></div><button class="ghost" onclick="myOrders()">我的订单</button><label>上架商品（登录后）</label><input id="prodName" placeholder="商品名称"><input id="prodPrice" type="number" min="0" step="0.01" placeholder="价格（元）"><textarea id="prodDescr" placeholder="商品说明"></textarea><button onclick="addProduct()">上架商品</button></div>'}
function memberSection(){return '<div class="sect" id="member"><h2>VIP会员 · 积分签到</h2></div><div class="card"><div id="memberInfo">加载会员信息…</div><button onclick="doCheckin()">每日签到 +10积分</button><div id="tierList"></div><p class="muted">VIP/SVIP 支付未开通，当前不收费、不假开通；签到积分真实累计，按积分升级。</p></div>'}
function articlesSection(){return '<div class="sect" id="articles"><h2>文章资讯</h2></div><div class="card"><div id="articleList">加载最新文章…</div></div>'}
function fillSections(d){
var tl=document.getElementById("topicList");if(tl)tl.innerHTML=d.topics&&d.topics.length?d.topics.map(function(t){return '<div class="item"><b>'+esc(t.title)+'</b><div class="muted">'+esc(t.author)+' · 回复 '+t.replies+' · 阅读 '+t.views+'</div><button class="small ghost" onclick="openTopic('+t.id+')">看话题 / 回复</button></div>'}).join(""):emptyBox("💬","还没有话题","社区刚开张，登录后发第一个话题，大家一起来聊。",'<button onclick="goLogin()">登录发话题</button>');
var pl=document.getElementById("productList");if(pl)pl.innerHTML=d.products&&d.products.length?d.products.map(function(x){return '<div class="item"><b>'+esc(x.name)+'</b> <span class="gold" style="font-size:24px;font-weight:900">'+yuan(x.price_cents)+'</span><div class="muted">'+esc(x.descr||"")+'</div><div class="muted">卖家 '+esc(x.seller)+'</div><button class="small" onclick="orderProduct('+x.id+')">下单意向</button></div>'}).join(""):emptyBox("🛍️","商城还没有商品","登录后上架第一个商品，下单只是意向单、不扣款。",'<button onclick="goLogin()">登录上架</button>');
var al=document.getElementById("articleList");if(al)al.innerHTML=d.posts&&d.posts.length?'<div class="artgrid">'+d.posts.map(artCard).join("")+'</div>':emptyBox("📰","还没有文章","登录后发布第一篇，文章会展示在这里和你的主页上。",'<button onclick="goLogin()">登录写文章</button>');}
async function refreshSections(){try{fillSections(await api("/api/home"))}catch(e){say(e.message)}}
async function postTopic(){if(needLogin("发话题"))return;try{await api("/api/topics",{method:"POST",body:{title:val("topicTitle"),body:val("topicBody")}});document.getElementById("topicTitle").value="";document.getElementById("topicBody").value="";say("话题已发布");await refreshSections()}catch(e){say(e.message)}}
async function openTopic(id){try{var d=await api("/api/topics/"+id);var t=d.topic;
document.getElementById("topicDetail").innerHTML='<div class="item"><h2>'+esc(t.title)+'</h2><p>'+esc(t.body)+'</p><div class="muted">'+esc(t.author)+' · 阅读 '+t.views+'</div></div>'+(d.replies.length?d.replies.map(function(r){return '<div class="item"><b>'+esc(r.author)+'</b><p>'+esc(r.body)+'</p></div>'}).join(""):'<p class="muted">还没有回复，来抢沙发。</p>')+'<textarea id="replyBody" placeholder="写回复（登录后）"></textarea><button onclick="postReply('+t.id+')">发表回复</button>';
document.getElementById("topicDetail").scrollIntoView()}catch(e){say(e.message)}}
async function postReply(id){if(needLogin("回复"))return;try{await api("/api/topics/"+id+"/replies",{method:"POST",body:{body:val("replyBody")}});say("回复已发表");await openTopic(id);await refreshSections()}catch(e){say(e.message)}}
async function addProduct(){if(needLogin("上架商品"))return;try{await api("/api/products",{method:"POST",body:{name:val("prodName"),price:Number(val("prodPrice")),descr:val("prodDescr")}});document.getElementById("prodName").value="";document.getElementById("prodPrice").value="";document.getElementById("prodDescr").value="";say("商品已上架");await refreshSections()}catch(e){say(e.message)}}
async function orderProduct(id){if(needLogin("下单"))return;try{var d=await api("/api/products/"+id+"/order",{method:"POST",body:{}});say(d.message);await myOrders()}catch(e){say(e.message)}}
async function myOrders(){if(needLogin("看订单"))return;try{var d=await api("/api/orders");
document.getElementById("orderList").innerHTML='<h2>我的订单（意向单 · 未支付）</h2>'+(d.orders.length?d.orders.map(function(o){return '<div class="item"><b>'+esc(o.product_name)+'</b> '+yuan(o.price_cents)+'<div class="muted">卖家 '+esc(o.seller)+' · 未支付意向单</div></div>'}).join(""):'<p class="muted">暂无订单</p>')+(d.sales.length?'<h2>卖出的意向单</h2>'+d.sales.map(function(o){return '<div class="item"><b>'+esc(o.product_name)+'</b> '+yuan(o.price_cents)+'<div class="muted">买家 '+esc(o.buyer)+' · 未支付意向单</div></div>'}).join(""):"")}catch(e){say(e.message)}}
async function loadMember(){try{var d=await api("/api/member");var mi=document.getElementById("memberInfo");if(!mi)return;
mi.innerHTML=d.me?'<p style="font-size:24px">我的积分 <b class="gold">'+d.me.points+'</b> · '+esc(d.me.level_title)+(d.me.next_at?' · 距下一级还差 '+d.me.to_next+' 分':" · 已满级")+'</p><p class="muted">'+(d.me.checked_today?"今天已签到，明天再来。":"今天还没签到，点下面按钮 +10 分。")+'</p>':'<p>登录后每日签到得积分、升级会员等级。</p>';
document.getElementById("tierList").innerHTML='<div class="grid">'+d.tiers.map(function(t){return '<div class="plugin"><b>'+esc(t.name)+'</b><p class="gold" style="font-size:22px;font-weight:900">'+esc(t.price)+'</p>'+t.benefits.map(function(b){return '<div class="muted">· '+esc(b)+'</div>'}).join("")+'</div>'}).join("")+'</div>'}catch(e){}}
async function doCheckin(){if(needLogin("签到"))return;try{var d=await api("/api/checkin",{method:"POST",body:{}});say("签到成功 +"+d.gained+" 积分，现在 "+d.me.points+" 分 · "+d.me.level_title);await loadMember()}catch(e){say(e.message);await loadMember()}}
async function homeView(){document.getElementById("nav").style.display="none";
var cats=[["生活","家","吃喝玩乐 · 日常好物 · 同城服务"],["学习","学","课程知识 · 技能成长 · 读书"],["娱乐","乐","视频音乐 · 游戏 · 影视"],["资讯","讯","新闻动态 · 文章 · 热点"],["服务","服","便民工具 · 办事 · 查询"],["商家","商","店铺品牌 · 推广 · 名片"],["科技","科","AI软件 · 互联网 · 智能"],["福音","恩","信仰祝福 · 分享 · 敬拜"]];
var quick=[["星聊","聊天 · 朋友圈 · 通话","https://xingliao.szxfuyin.com/"],["星视","短视频 · 全球推流","https://xingshi.szxfuyin.com/"],["福音传递爱","主站 · 博客 · 直播","https://szxfuyin.com/"],["马斯克动态","火箭 · 星舰 · Tesla","https://spacexsidragon.com/"],["天气预报","查天气 · 出行参考","https://www.weather.com.cn/"],["地图导航","找地点 · 查路线","https://map.baidu.com/"],["在线翻译","中英互译 · 多语言","https://fanyi.baidu.com/"],["GitHub","全球开源 · 开发灵感","https://github.com/"]];
var now=new Date();var week=["日","一","二","三","四","五","六"][now.getDay()];
var slides=[["综合门户 · 万象汇一页","一扇智门，汇聚你的全部世界","文章、社区、商城、会员、个人主页与商家名片——不用登录先逛，登录后免费建你自己的专属网址。","linear-gradient(120deg,#071d33,#155e9c 60%,#0e7490)","免费注册建站","authView('register')"],
["社区 · 商城 · VIP会员","聊一聊，逛一逛，签到升级","社区发话题回复、商城上架下单意向、每日签到 +10 积分升级会员，真实数据、真实累计。","linear-gradient(120deg,#3b0764,#7c3aed 55%,#db2777)","去社区逛逛","document.getElementById('community').scrollIntoView({behavior:'smooth'})"],
["整套模板 · 插件市场","6套模板 8个插件，一键装上","深海金、葡萄紫、湖水青等整套模板，时钟日历待办计算器等真插件，装卸自由、本机保存。","linear-gradient(120deg,#052e22,#0f766e 55%,#22c55e)","看模板插件","document.getElementById('templates').scrollIntoView({behavior:'smooth'})"]];
v('<section class="carousel">'+slides.map(function(x,i){return '<div class="slide'+(i===0?" on":"")+'" style="background:'+x[3]+'"><span class="badge">'+x[0]+'</span><h2>'+x[1]+'</h2><p>'+x[2]+'</p><div><button onclick="'+x[5]+'">'+x[4]+'</button></div></div>'}).join("")+'<div class="dots">'+slides.map(function(x,i){return '<button class="'+(i===0?"on":"")+'" onclick="showSlide('+i+')" aria-label="第'+(i+1)+'张"></button>'}).join("")+'</div></section>'+
'<div class="searchbar"><input id="hq" placeholder="搜主页、商家、文章、分类" onkeydown="if(event.key===\\'Enter\\')homeSearch()"><button onclick="homeSearch()">搜索</button></div>'+
'<div class="chips"><button onclick="catSearch(\\'生活\\')">生活</button><button onclick="catSearch(\\'科技\\')">科技</button><button onclick="catSearch(\\'商家\\')">商家</button><button onclick="catSearch(\\'福音\\')">福音</button><button onclick="document.getElementById(\\'articles\\').scrollIntoView({behavior:\\'smooth\\'})">最新文章</button><button onclick="document.getElementById(\\'community\\').scrollIntoView({behavior:\\'smooth\\'})">社区话题</button><button onclick="authView(\\'register\\')">免费建站</button></div>'+
'<div class="sect" id="muse-invite"><h2>Muse 邀请码 · 免费领取词元</h2></div><div class="card" style="text-align:center;padding:34px 22px;border:2px solid #f2c14e;background:linear-gradient(120deg,rgba(242,193,78,.22),rgba(14,165,233,.20))"><p style="font-size:clamp(22px,4vw,30px);line-height:1.5;font-weight:800;margin:6px 0">快来看看你的个人 AI 智能体 Muse。在加入后的48小时内通过“设置”兑现我的邀请码，我们就能分别获得10亿个 Muse 词元。</p><div style="display:flex;flex-wrap:wrap;gap:16px;justify-content:center;margin:22px 0">'+["8BB5Y7","4NQS89","HH4R7T"].map(function(c){return '<button onclick="navigator.clipboard&&navigator.clipboard.writeText(\\''+c+'\\');this.textContent=\\'已复制 '+c+'\\'" style="font-size:clamp(30px,6vw,44px);font-weight:900;letter-spacing:3px;padding:16px 30px;border-radius:18px">'+c+'</button>'}).join("")+'</div><p class="muted" style="font-size:19px">点邀请码即可复制。先打开链接加入 Muse，再在加入后48小时内到“设置”里兑换邀请码。</p><a href="https://muse.ai/join" target="_blank" rel="noopener" style="display:inline-block;font-size:26px;font-weight:900;padding:16px 38px;border-radius:999px;background:#f2c14e;color:#071d33;text-decoration:none">打开 https://muse.ai/join 加入</a></div>'+
'<div class="portal"><div>'+
articlesSection()+
'<div class="sect" id="cats"><h2>综合分类</h2></div><div class="grid">'+cats.map(function(c){return '<button class="cat" onclick="catSearch(\\''+c[0]+'\\')"><i>'+c[1]+'</i><br>'+c[0]+'<span>'+c[2]+'</span></button>'}).join("")+'</div>'+
communitySection()+shopSection()+memberSection()+
'</div><aside class="side">'+
'<div class="card"><h3>今日门户</h3><div class="widgets" style="grid-template-columns:1fr 1fr;margin:0"><div class="widget"><b>'+(now.getMonth()+1)+'月'+now.getDate()+'日</b><br>星期'+week+'</div><div class="widget"><b>8大分类</b><br>生活到科技</div><div class="widget"><b>10平台</b><br>登录入口</div><div class="widget"><b>免费建站</b><br>专属网址</div></div></div>'+
'<div id="homeData"><div class="card">加载热门内容…</div></div>'+
'<div class="card"><h3>精选直达</h3><div class="quick">'+quick.map(function(q){return '<a href="'+q[2]+'" target="_blank" rel="noopener">'+q[0]+'<span>'+q[1]+'</span></a>'}).join("")+'</div></div>'+
'<div class="card"><h3>会员签到</h3><p class="muted">每日签到 +10 积分，积分升级会员等级。VIP支付未开通，不收费、不假开通。</p><button onclick="document.getElementById(\\'member\\').scrollIntoView({behavior:\\'smooth\\'})">去签到</button></div>'+
'</aside></div>'+
tplSection()+pluginSection()+settingsSection()+platformGrid()+
'<div class="sect" id="login"><h2>登录 / 注册</h2></div><div class="card" style="max-width:640px"><h2 style="margin-top:0">手机号 / 邮箱登录</h2><label>手机号或邮箱</label><input id="account" placeholder="138开头的11位手机号或邮箱"><label>密码</label><input id="pw" type="password" placeholder="至少6位">'+
'<button onclick="doLogin()">登录进入</button><button class="ghost" onclick="authView(\\'register\\')">注册新账号</button><button class="ghost" onclick="authView(\\'reset\\')">忘记密码</button><p class="muted">注册即建站：专属网址、链接管理、文章发布、访问统计，手机上就能管。恢复码找回密码，不花钱。</p></div>');
startCarousel();
setInterval(function(){var e=document.getElementById("clk");if(e)e.textContent=new Date().toLocaleTimeString("zh-CN")},1000);try{var d=await api("/api/home");fillSections(d);loadMember();
document.getElementById("homeData").innerHTML='<div class="card"><h3>门户动态</h3><div class="stat"><div><b>'+d.stats.pages+'</b>公开主页</div><div><b>'+d.stats.posts+'</b>文章</div><div><b>'+d.stats.users+'</b>用户</div></div></div>'+
'<div class="card"><h3>热门主页</h3>'+(d.pages.length?d.pages.map(function(p,i){return '<div class="hotitem"><span class="no">'+(i+1)+'</span><div><a href="/p/'+esc(p.slug)+'"><b>'+esc(p.title)+'</b></a><div class="muted">'+esc(p.subtitle||"")+' · 访问 '+p.views+'</div></div></div>'}).join(""):emptyBox("🏠","还没有公开主页","注册后第一个建站就是你。",'<button class="small" onclick="authView(\\'register\\')">免费建站</button>'))+'</div>'+
'<div class="card"><h3>最新文章</h3>'+(d.posts.length?d.posts.map(function(p,i){return '<div class="hotitem"><span class="no">'+(i+1)+'</span><div><a href="/p/'+esc(p.slug)+'/a/'+p.id+'"><b>'+esc(p.title)+'</b></a><div class="muted">'+esc(p.page_title)+' · 阅读 '+p.views+'</div></div></div>'}).join(""):emptyBox("📰","还没有文章","登录后发布第一篇。",'<button class="small" onclick="goLogin()">登录写文章</button>'))+'</div>';
}catch(e){document.getElementById("homeData").innerHTML='<div class="card">'+esc(e.message)+'</div>'}}
function catSearch(c){document.getElementById("hq").value=c;homeSearch()}
async function homeSearch(){var q=val("hq");var d=await api("/api/discover?q="+encodeURIComponent(q));
document.getElementById("homeData").innerHTML='<div class="card"><h2>搜索结果</h2>'+(d.pages.length?d.pages.map(function(p){return '<div class="item"><a href="/p/'+esc(p.slug)+'"><b>'+esc(p.title)+'</b></a><div class="muted">'+esc(p.subtitle||"")+'</div></div>'}).join(""):"没找到，换个词或注册建你的主页。")+'</div>'}

function authView(mode){
document.getElementById("nav").style.display="none";
if(mode==="reset"){v('<div class="card"><h2>用恢复码找回密码</h2>'+
'<label>手机号</label><input id="phone" inputmode="numeric">'+
'<label>恢复码（注册时给你的那串）</label><input id="code">'+
'<label>新密码（至少6位）</label><input id="pw" type="password">'+
'<button onclick="doReset()">重置密码</button><button class="ghost" onclick="authView(\\'login\\')">返回登录</button></div>');return}
if(mode==="register"){v('<div class="card"><h2>注册NovaGate 新星智门</h2>'+
'<label>名字</label><input id="name"><label>手机号</label><input id="phone" inputmode="numeric">'+
'<label>邮箱（可选，也能用来登录）</label><input id="email">'+
'<label>密码（至少6位）</label><input id="pw" type="password">'+
'<button onclick="doRegister()">注册并建站</button><button class="ghost" onclick="authView(\\'login\\')">已有账号登录</button>'+
'<p class="muted">注册后会给你一串恢复码，请截图保存，忘记密码靠它找回。短信验证码需付费开通，当前未开通，不收你钱。</p></div>');return}
v('<div class="card"><h2>登录</h2><label>手机号或邮箱</label><input id="account">'+
'<label>密码</label><input id="pw" type="password">'+
'<button onclick="doLogin()">登录</button><button class="ghost" onclick="authView(\\'register\\')">注册新账号</button>'+
'<button class="ghost" onclick="authView(\\'reset\\')">忘记密码</button></div>'+
'<div class="card"><h2>先看看别人的主页</h2><div id="disc">加载中…</div></div>');
loadDiscover("disc");}
async function afterAuth(d,code){token=d.token;store.set("dengta_token",token);me=d.user;
if(code)say("请立刻截图保存你的恢复码："+code+"（只显示这一次，忘记密码靠它找回）");
await loadMy()}
async function doRegister(){try{var d=await api("/api/register",{method:"POST",body:{
name:val("name"),phone:val("phone"),email:val("email"),password:val("pw")}});await afterAuth(d,d.recovery_code)}
catch(e){say(e.message)}}
async function doLogin(){try{var d=await api("/api/login",{method:"POST",body:{
account:val("account"),password:val("pw")}});await afterAuth(d)}catch(e){say(e.message)}}
async function doReset(){try{var d=await api("/api/reset",{method:"POST",body:{
phone:val("phone"),recovery_code:val("code"),new_password:val("pw")}});await afterAuth(d,d.recovery_code)}
catch(e){say(e.message)}}
function val(id){return document.getElementById(id).value.trim()}
async function loadMy(){try{data=await api("/api/my");me=data.user;
document.getElementById("nav").style.display="flex";render()}catch(e){token="";store.del("dengta_token");authView("login")}}
document.getElementById("nav").addEventListener("click",function(e){
var t=e.target.getAttribute("data-t");if(!t)return;tab=t;
[].forEach.call(this.children,function(b){b.className=b.getAttribute("data-t")===t?"on":""});render()});
function render(){if(tab==="home")renderHome();else if(tab==="links")renderLinks();
else if(tab==="posts")renderPosts();else if(tab==="discover")renderDiscover();else renderAccount()}
function renderHome(){var p=data.page||{slug:"",title:me.name,subtitle:"",intro:"",theme:"深海金",published:1};
var themes=["深海金","橄榄绿","葡萄紫","砖红暖","湖水青","米白简"];
var pub=data.page?location.origin+"/p/"+data.page.slug:"";
v((data.stats?'<div class="stat"><div><b>'+data.stats.views+'</b>主页访问</div><div><b>'+
data.stats.clicks+'</b>链接点击</div><div><b>'+data.stats.post_views+'</b>文章阅读</div></div>':"")+
'<div class="card"><h2>编辑我的主页</h2>'+
'<label>专属网址（小写字母数字，如 fuyin）</label><input id="slug" value="'+esc(p.slug)+'">'+
(data.page?'<p>你的主页地址：<a href="'+pub+'" target="_blank">'+pub+'</a><br>'+
'<button class="small ghost" onclick="copyLink()">复制地址发给朋友</button></p>':"")+
'<label>主页标题</label><input id="title" value="'+esc(p.title)+'">'+
'<label>一句话介绍</label><input id="subtitle" value="'+esc(p.subtitle)+'">'+
'<label>详细介绍</label><textarea id="intro">'+esc(p.intro)+'</textarea>'+
'<label>主题颜色</label><select id="theme">'+themes.map(function(t){
return '<option'+(t===p.theme?" selected":"")+'>'+t+'</option>'}).join("")+'</select>'+
'<label><input type="checkbox" id="published" style="width:auto" '+(p.published?"checked":"")+'> 公开发布（取消勾选别人就看不到）</label>'+
'<button onclick="savePage()">保存主页</button></div>')}
async function savePage(){try{await api("/api/page",{method:"PUT",body:{slug:val("slug"),title:val("title"),
subtitle:val("subtitle"),intro:val("intro"),theme:val("theme"),
published:document.getElementById("published").checked}});say("主页已保存");await loadMy()}catch(e){say(e.message)}}
function copyLink(){var u=location.origin+"/p/"+data.page.slug;
if(navigator.clipboard)navigator.clipboard.writeText(u);say("已复制："+u)}
function renderLinks(){if(!data.page){v('<div class="card">先到「我的主页」保存主页，再来加链接。</div>');return}
v('<div class="card"><h2>添加链接</h2><label>链接标题（如：我的视频号 / 店铺 / 官网）</label><input id="lt">'+
'<label>网址（https:// 开头）</label><input id="lu" placeholder="https://">'+
'<label>备注（可选）</label><input id="ln"><button onclick="addLink()">添加</button></div>'+
'<div class="card"><h2>我的链接</h2>'+(data.links.length?data.links.map(function(l){
return '<div class="item"><b>'+esc(l.title)+'</b>'+(l.enabled?"":"（已停用）")+
'<div class="muted">'+esc(l.url)+' · 点击 '+l.clicks+' 次</div>'+
'<button class="small ghost" onclick="moveLink('+l.id+',\\'up\\')">上移</button>'+
'<button class="small ghost" onclick="moveLink('+l.id+',\\'down\\')">下移</button>'+
'<button class="small ghost" onclick="toggleLink('+l.id+','+(l.enabled?"false":"true")+')">'+(l.enabled?"停用":"启用")+'</button>'+
'<button class="small ghost" onclick="delLink('+l.id+')">删除</button></div>'}).join(""):"还没有链接，先加第一条。")+'</div>')}
async function addLink(){try{await api("/api/links",{method:"POST",body:{title:val("lt"),url:val("lu"),note:val("ln")}});
say("链接已添加");await loadMy()}catch(e){say(e.message)}}
async function moveLink(id,dir){await api("/api/links/"+id+"/move",{method:"POST",body:{dir:dir}});await loadMy()}
async function toggleLink(id,en){await api("/api/links/"+id,{method:"PUT",body:{enabled:en}});await loadMy()}
async function delLink(id){if(confirm("删除这条链接？")){await api("/api/links/"+id,{method:"DELETE"});await loadMy()}}
function renderPosts(){if(!data.page){v('<div class="card">先到「我的主页」保存主页，再来写文章。</div>');return}
v('<div class="card"><h2>写文章</h2><label>标题</label><input id="pt">'+
'<label>正文</label><textarea id="pb" style="min-height:180px"></textarea>'+
'<button onclick="addPost()">发布文章</button></div>'+
'<div class="card"><h2>我的文章</h2>'+(data.posts.length?data.posts.map(function(p){
return '<div class="item"><b>'+esc(p.title)+'</b>'+(p.published?"":"（草稿）")+
'<div class="muted">阅读 '+p.views+' 次</div>'+
'<button class="small ghost" onclick="togglePost('+p.id+','+(p.published?"false":"true")+')">'+(p.published?"转草稿":"发布")+'</button>'+
'<button class="small ghost" onclick="delPost('+p.id+')">删除</button></div>'}).join(""):"还没有文章。")+'</div>')}
async function addPost(){try{await api("/api/posts",{method:"POST",body:{title:val("pt"),body:val("pb")}});
say("文章已发布");await loadMy()}catch(e){say(e.message)}}
async function togglePost(id,pub){var p=data.posts.filter(function(x){return x.id===id})[0];
await api("/api/posts/"+id,{method:"PUT",body:{title:p.title,body:p.body,published:pub}});await loadMy()}
async function delPost(id){if(confirm("删除这篇文章？")){await api("/api/posts/"+id,{method:"DELETE"});await loadMy()}}
function renderDiscover(){v('<div class="card"><h2>发现主页</h2><div class="row"><input id="q" placeholder="搜名字或网址">'+
'<button onclick="loadDiscover(\\'disc\\',val(\\'q\\'))">搜索</button></div><div id="disc">加载中…</div></div>');
loadDiscover("disc","")}
async function loadDiscover(id,q){try{var d=await api("/api/discover?q="+encodeURIComponent(q||""));
document.getElementById(id).innerHTML=d.pages.length?d.pages.map(function(p){
return '<div class="item"><a href="/p/'+esc(p.slug)+'" target="_blank"><b>'+esc(p.title)+'</b></a>'+
'<div class="muted">'+esc(p.subtitle||"")+' · 访问 '+p.views+'</div></div>'}).join(""):"暂时还没有公开主页。"}
catch(e){document.getElementById(id).textContent=e.message}}
function renderAccount(){v('<div class="card"><h2>账号</h2><p>'+esc(me.name)+'<br>手机号 '+esc(me.phone)+
(me.email?'<br>邮箱 '+esc(me.email):"")+'</p>'+
'<label>旧密码</label><input id="old" type="password"><label>新密码</label><input id="newpw" type="password">'+
'<button onclick="changePw()">修改密码</button><button class="ghost" onclick="logout()">退出登录</button>'+
'<p class="muted">各大平台一键登录需各平台开发者审核开通，当前未开通；手机号+密码+恢复码可完整使用，不花钱。</p></div>')}
async function changePw(){try{await api("/api/change-password",{method:"POST",body:{
old_password:val("old"),new_password:val("newpw")}});say("密码已修改")}catch(e){say(e.message)}}
function logout(){token="";store.del("dengta_token");say("已退出");homeView()}
if(token)loadMy();else homeView();
</script></body></html>`;
