// 《NovaGate 新星智门》综合门户建站（原《灯塔一页》更名，数据库表名保留兼容） — Cloudflare Worker + D1 单文件全栈
// 原创品牌与代码 © song。蒸馏 LinkStack / Linkwarden 的架构思路（AGPL-3.0），不复制其代码、品牌、界面素材。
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
  ];
  for (const s of stmts) await db.prepare(s).run();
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
<style>body{margin:0;font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;background:${bg};color:${fg};font-size:19px;line-height:1.6}
main{max-width:640px;margin:0 auto;padding:36px 20px 60px;text-align:center}
.avatar{width:92px;height:92px;border-radius:50%;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;
font-size:42px;font-weight:800;background:${accent};color:${bg}}
h1{font-size:34px;margin:6px 0}.sub{opacity:.88;font-size:20px}.intro{text-align:left;white-space:pre-wrap;margin:22px 0}
.link,.post{display:block;text-align:left;text-decoration:none;color:${fg};border:2px solid ${accent};border-radius:16px;
padding:16px 18px;margin:14px 0;background:rgba(127,127,127,.14)}
.link b,.post b{display:block;font-size:21px}.link span,.post span{display:block;opacity:.85;font-size:16px;margin-top:3px}
h2{text-align:left;font-size:24px;margin:30px 0 6px}footer{opacity:.7;font-size:15px;margin-top:44px}
footer a{color:${accent}}</style></head><body><main>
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
      const posts=(await db.prepare(`SELECT p.title,p.views,p.created_at,g.slug,g.title AS page_title FROM dengta_posts p JOIN dengta_pages g ON g.id=p.page_id WHERE p.published=1 AND g.published=1 ORDER BY p.created_at DESC LIMIT 12`).all()).results;
      const c=await db.prepare("SELECT (SELECT COUNT(*) FROM dengta_pages WHERE published=1) pages,(SELECT COUNT(*) FROM dengta_posts WHERE published=1) posts,(SELECT COUNT(*) FROM dengta_users) users").first();
      return json({ok:true,pages,posts,stats:c,categories:["生活","学习","娱乐","资讯","服务","商家","科技","福音"]});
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
*{box-sizing:border-box}body{margin:0;font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;
background:#0b2a4a;color:#fff;font-size:19px;line-height:1.6}
main{max-width:720px;margin:0 auto;padding:22px 16px 90px}
.brand{display:flex;align-items:center;gap:16px;margin-top:8px}.logo{width:84px;height:84px;flex:0 0 84px}.logo svg{width:100%;height:100%;display:block;filter:drop-shadow(0 8px 18px rgba(0,0,0,.35))}.en{letter-spacing:3px;font-size:15px;color:#7fe7dc;font-weight:700}h1{font-size:40px;margin:0;line-height:1.15}.gold{color:#f2c14e}.sub{opacity:.9;font-size:20px}
.card{background:rgba(255,255,255,.08);border:1px solid rgba(242,193,78,.45);border-radius:18px;padding:18px;margin:16px 0}
label{display:block;font-size:17px;margin:12px 0 4px;opacity:.92}
input,textarea,select{width:100%;font-size:19px;padding:13px;border-radius:12px;border:1px solid #7fa3c4;
background:#fff;color:#12263a}textarea{min-height:110px}
button{font-size:20px;font-weight:700;padding:14px 20px;border:0;border-radius:14px;background:#f2c14e;color:#0b2a4a;
cursor:pointer;margin:8px 6px 8px 0}button.ghost{background:transparent;color:#f2c14e;border:2px solid #f2c14e}
button.small{font-size:17px;padding:9px 14px}.row{display:flex;gap:10px;flex-wrap:wrap}.row>*{flex:1}
nav{position:fixed;left:0;right:0;bottom:0;background:#071d33;display:flex;border-top:1px solid #f2c14e}
nav button{flex:1;background:none;color:#fff;border-radius:0;margin:0;padding:15px 2px;font-size:18px}
nav button.on{color:#f2c14e}.item{border-top:1px solid rgba(255,255,255,.25);padding:12px 0}
.item b{font-size:21px}.muted{opacity:.82;font-size:16px}.msg{white-space:pre-wrap;color:#ffe9a8;font-size:18px}
a{color:#f2c14e}.stat{display:flex;gap:10px}.stat div{flex:1;text-align:center;background:rgba(255,255,255,.08);
border-radius:14px;padding:12px}.stat b{display:block;font-size:30px;color:#f2c14e}body{font-size:21px;background:radial-gradient(900px 500px at 50% -100px,#1d4e89,#071d33)}h2{font-size:30px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.cat,.plat{background:linear-gradient(145deg,rgba(255,255,255,.14),rgba(255,255,255,.05));border:1px solid rgba(242,193,78,.5);border-radius:18px;padding:18px;font-size:23px;font-weight:800;color:#fff;text-decoration:none}.cat span{display:block;font-size:17px;font-weight:400;opacity:.85}.plat{text-align:center;font-size:20px;padding:16px 6px}.hero{text-align:center;padding:18px 0}.hero .logo{width:120px;height:120px;margin:auto}.hero h1{font-size:46px}
</style></head><body><main>
<div class="brand"><span class="logo" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="NovaGate 新星智门标志"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#02040f"/><stop offset=".55" stop-color="#0a1e4a"/><stop offset="1" stop-color="#123a7d"/></linearGradient><radialGradient id="halo" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".3" stop-color="#7dd3fc" stop-opacity=".6"/><stop offset=".65" stop-color="#f2a93b" stop-opacity=".28"/><stop offset="1" stop-color="#f2a93b" stop-opacity="0"/></radialGradient><linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff7cc"/><stop offset=".5" stop-color="#f2c14e"/><stop offset="1" stop-color="#d97706"/></linearGradient><linearGradient id="nova" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#bae6fd"/><stop offset="1" stop-color="#f2a93b"/></linearGradient></defs><rect x="4" y="4" width="120" height="120" rx="30" fill="url(#g)"/><circle cx="24" cy="26" r="2" fill="#fff"/><circle cx="104" cy="22" r="2.4" fill="#fff"/><circle cx="112" cy="58" r="1.8" fill="#bae6fd"/><circle cx="16" cy="66" r="1.8" fill="#bae6fd"/><circle cx="64" cy="56" r="44" fill="url(#halo)"/><circle cx="64" cy="56" r="40" fill="none" stroke="url(#gold)" stroke-width="7"/><circle cx="64" cy="56" r="40" fill="none" stroke="#7dd3fc" stroke-width="2.5" stroke-dasharray="10 14" opacity=".9"/><path d="M64 18 L72 48 L102 56 L72 64 L64 94 L56 64 L26 56 L56 48 Z" fill="url(#nova)"/><circle cx="64" cy="56" r="8" fill="#ffffff"/><path d="M30 116 C30 102 44 96 64 96 C84 96 98 102 98 116" fill="none" stroke="url(#gold)" stroke-width="8" stroke-linecap="round"/><path d="M18 116 H110" stroke="#7dd3fc" stroke-width="5" stroke-linecap="round"/></svg></span><div><h1>NovaGate <span class="gold">新星智门</span></h1><div class="en">NOVAGATE</div></div></div>
<div class="sub">新星开智门，万象汇一页。个人、商家、生活、学习、娱乐、资讯、服务综合门户：专属网址、重要链接、文章发布，手机上就能管。</div>
<div id="msg" class="msg"></div><div id="view"></div>
</main>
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

function platformGrid(){var ps=[["github","GitHub"],["google","Google"],["wechat","微信"],["douyin","抖音"],["qq","QQ"],["weibo","微博"],["x","X"],["facebook","Facebook"],["xiaohongshu","小红书"],["xigua","西瓜视频"]];
return '<div class="card"><h2>各大平台登录</h2><div class="grid">'+ps.map(function(x){return '<a class="plat" href="/api/auth/oauth/'+x[0]+'">'+x[1]+' 登录</a>'}).join("")+'</div><p class="muted">已配置密钥的平台真跳转登录；未开通的点开会如实提示待开通，不假登录。</p></div>'}
async function homeView(){document.getElementById("nav").style.display="none";
var cats=[["生活","吃喝玩乐·日常"],["学习","课程·知识·技能"],["娱乐","视频·音乐·游戏"],["资讯","新闻·动态·文章"],["服务","工具·便民·办事"],["商家","店铺·品牌·推广"],["科技","AI·软件·互联网"],["福音","信仰·祝福·分享"]];
v('<div class="hero"><h2>综合门户 · 万象汇一页</h2><p class="sub">不用登录先逛：分类、主页、文章全展示。登录后建你自己的专属网址。</p>'+
'<div class="row"><input id="hq" placeholder="搜主页、商家、文章"><button onclick="homeSearch()">搜索</button></div></div>'+
'<div class="grid">'+cats.map(function(c){return '<button class="cat" onclick="catSearch(\\''+c[0]+'\\')">'+c[0]+'<span>'+c[1]+'</span></button>'}).join("")+'</div>'+
'<div id="homeData"><div class="card">加载综合内容…</div></div>'+platformGrid()+
'<div class="card"><h2>手机号 / 邮箱登录</h2><label>手机号或邮箱</label><input id="account"><label>密码</label><input id="pw" type="password">'+
'<button onclick="doLogin()">登录</button><button class="ghost" onclick="authView(\\'register\\')">注册新账号</button><button class="ghost" onclick="authView(\\'reset\\')">忘记密码</button></div>');
try{var d=await api("/api/home");
document.getElementById("homeData").innerHTML='<div class="stat"><div><b>'+d.stats.pages+'</b>公开主页</div><div><b>'+d.stats.posts+'</b>文章</div><div><b>'+d.stats.users+'</b>用户</div></div>'+
'<div class="card"><h2>热门主页</h2>'+(d.pages.length?d.pages.map(function(p){return '<div class="item"><a href="/p/'+esc(p.slug)+'"><b>'+esc(p.title)+'</b></a><div class="muted">'+esc(p.subtitle||"")+' · 访问 '+p.views+'</div></div>'}).join(""):"暂无公开主页，注册后第一个建站就是你。")+'</div>'+
'<div class="card"><h2>最新文章</h2>'+(d.posts.length?d.posts.map(function(p){return '<div class="item"><b>'+esc(p.title)+'</b><div class="muted">'+esc(p.page_title)+' · 阅读 '+p.views+'</div></div>'}).join(""):"暂无文章。")+'</div>';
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
