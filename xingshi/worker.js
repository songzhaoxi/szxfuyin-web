// 《星视》福音短视频 v1.0 — 原创代码 © song / 福音传递爱 · 星语
// 架构蒸馏（只参考思路，不复制代码/品牌/素材）：
//  - Loops (joinloops/loops-server, AGPL-3.0)：竖屏上下滑、推荐/关注双流、话题、评论点赞分享
//  - PeerTube (Chocobozzz/PeerTube, AGPL-3.0)：频道/视频数据模型、媒体分片与 Range 播放思路
// 两者均为 AGPL，本产品为原创实现，不含其代码。
// 部署形态：一个 Cloudflare Worker（前端+API）+ D1。绑定星聊同一个 D1 即与星聊同账号体系；
// 媒体切 ≤900KB 分片存 media_chunks（免费方案，不用 R2、不绑卡），播放支持 Range。

const PART_SIZE = 1536 * 1024; // 1.5MB 大分片（D1 单行上限 2MB 内），请求数比 900KB 少约 40%
const MAX_FILE = 200 * 1024 * 1024;
const EFFECTS = ["天使之翼","白鸽橄榄","伯利恒之星","圣灵火焰","彩虹之约","挪亚方舟","生命河","金色号角","橄榄枝环","新耶路撒冷","晨星之光","恩典雨露"];
const MIME_OK = ["video/mp4","video/webm","video/quicktime","image/jpeg","image/png","image/webp","image/gif"];

function now(){ return Date.now(); }
function json(obj, status){ return new Response(JSON.stringify(obj), { status: status||200, headers:{ "content-type":"application/json; charset=utf-8", "cache-control":"no-store" } }); }
function err(msg, status){ return json({ ok:false, error:msg }, status||400); }
function hex(buf){ return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,"0")).join(""); }
function unhex(s){ const a=new Uint8Array(s.length/2); for(let i=0;i<a.length;i++) a[i]=parseInt(s.substr(i*2,2),16); return a; }
function randHex(n){ const a=new Uint8Array(n); crypto.getRandomValues(a); return hex(a.buffer); }
async function hashPassword(password, saltHex){
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name:"PBKDF2", salt:unhex(saltHex), iterations:100000, hash:"SHA-256" }, key, 256);
  return hex(bits);
}
// ---- 手机号 / 找回密码 ----
function normalizePhone(v){
  let x = String(v||"").trim().replace(/[\s\-()]/g,"");
  if(x.startsWith("+86")) x = x.slice(3);
  else if(x.startsWith("0086")) x = x.slice(4);
  else if(x.startsWith("86") && x.length===13) x = x.slice(2);
  return x;
}
function validPhone(v){
  const x = normalizePhone(v);
  if(/^1[3-9]\d{9}$/.test(x)) return x;                 // 中国大陆手机号
  if(/^\+\d{7,15}$/.test(String(v||"").trim().replace(/[\s\-()]/g,""))) return String(v).trim().replace(/[\s\-()]/g,""); // 国际号码带 +
  return "";
}
async function sha256Hex(text){
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return hex(buf);
}
function makeRecoveryCode(){
  const h = randHex(6).toUpperCase();
  return "XY-" + h.slice(0,4) + "-" + h.slice(4,8) + "-" + h.slice(8,12);
}
function normRecovery(c){ return String(c||"").trim().toUpperCase().replace(/\s/g,""); }
async function setRecovery(env, userId){
  const code = makeRecoveryCode(), salt = randHex(16);
  const hash = await sha256Hex(salt + ":" + normRecovery(code));
  await env.DB.prepare("UPDATE users SET recovery_hash=?, recovery_salt=? WHERE id=?").bind(hash, salt, userId).run();
  return code;
}
async function checkRecovery(user, code){
  if(!user || !user.recovery_hash || !user.recovery_salt || !code) return false;
  return (await sha256Hex(user.recovery_salt + ":" + normRecovery(code))) === user.recovery_hash;
}
function mailConfigured(env){ return !!(env.RESEND_API_KEY && env.MAIL_FROM); }
function smsConfigured(env){ return !!((env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM) || env.SMS_WEBHOOK_URL); }
async function sendEmailCode(env, email, code){
  const r = await fetch("https://api.resend.com/emails", { method:"POST",
    headers:{ authorization:"Bearer "+env.RESEND_API_KEY, "content-type":"application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to:[email], subject:"星视找回密码验证码",
      text:"你的星视验证码是 "+code+"，10 分钟内有效。不是本人操作请忽略。" }) });
  if(!r.ok) throw new Error("邮件发送失败");
}
async function sendSmsCode(env, phone, code){
  const text = "【星视】验证码 "+code+"，10分钟内有效。不是本人操作请忽略。";
  if(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM){
    const to = phone.startsWith("+") ? phone : "+86"+phone;
    const r = await fetch("https://api.twilio.com/2010-04-01/Accounts/"+env.TWILIO_ACCOUNT_SID+"/Messages.json", { method:"POST",
      headers:{ authorization:"Basic "+btoa(env.TWILIO_ACCOUNT_SID+":"+env.TWILIO_AUTH_TOKEN), "content-type":"application/x-www-form-urlencoded" },
      body:new URLSearchParams({ To:to, From:env.TWILIO_FROM, Body:text }).toString() });
    if(!r.ok) throw new Error("短信发送失败");
    return;
  }
  const headers = { "content-type":"application/json" };
  if(env.SMS_WEBHOOK_TOKEN) headers.authorization = "Bearer "+env.SMS_WEBHOOK_TOKEN;
  const r = await fetch(env.SMS_WEBHOOK_URL, { method:"POST", headers, body: JSON.stringify({ phone, code, text }) });
  if(!r.ok) throw new Error("短信发送失败");
}
function levelOf(xp){ return Math.floor(Math.sqrt((xp||0)/100)) + 1; }
function medalsOf(xp){ const m=[]; if(xp>=100)m.push("初信之光"); if(xp>=500)m.push("传道新星"); if(xp>=2000)m.push("福音使者"); if(xp>=5000)m.push("星语守护"); return m; }
function publicUser(u){
  if(!u) return null;
  return { id:u.id, name:u.name, xingyu_no:u.xingyu_no, bio:u.bio||"", bubble:u.bubble||"star",
    name_style:u.name_style||"rainbow", xp:u.xp||0, level:levelOf(u.xp||0), medals:medalsOf(u.xp||0),
    avatar_url: u.avatar_key ? "/media/"+u.avatar_key : null };
}
function meUser(u){
  const m = publicUser(u);
  m.email = (u.email && !/@(oauth\.xingshi\.local|phone\.xingshi\.local)$/.test(u.email)) ? u.email : "";
  m.phone = u.phone || "";
  m.has_recovery = !!u.recovery_hash;
  return m;
}

let schemaReady = false;
async function ensureSchema(env){
  if(schemaReady) return;
  const stmts = [
    // 与星聊同表同列：绑定同一个 D1 时账号互通；独立部署时自动建表
    "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, name TEXT NOT NULL, xingyu_no TEXT NOT NULL UNIQUE, avatar_key TEXT, bio TEXT DEFAULT '', bubble TEXT DEFAULT 'star', name_style TEXT DEFAULT 'rainbow', xp INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS media_files (media_key TEXT PRIMARY KEY, user_id INTEGER NOT NULL, filename TEXT, mime TEXT, total_size INTEGER NOT NULL DEFAULT 0, part_size INTEGER NOT NULL, parts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'uploading', created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS media_chunks (media_key TEXT NOT NULL, part_number INTEGER NOT NULL, data BLOB NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (media_key, part_number))",
    "CREATE TABLE IF NOT EXISTS xingshi_videos (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', caption TEXT DEFAULT '', tags TEXT DEFAULT '', bible_ref TEXT DEFAULT '', effect TEXT DEFAULT '', media_key TEXT, cover_key TEXT, media_type TEXT NOT NULL DEFAULT 'video', media_mime TEXT, external_url TEXT, views INTEGER NOT NULL DEFAULT 0, shares INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_xs_videos_time ON xingshi_videos(id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_xs_videos_user ON xingshi_videos(user_id, id DESC)",
    "CREATE TABLE IF NOT EXISTS xingshi_likes (video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (video_id, user_id))",
    "CREATE TABLE IF NOT EXISTS xingshi_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_xs_comments ON xingshi_comments(video_id, id)",
    "CREATE TABLE IF NOT EXISTS xingshi_follows (follower_id INTEGER NOT NULL, followee_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (follower_id, followee_id))",
    "CREATE TABLE IF NOT EXISTS xingshi_favorites (video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (video_id, user_id))",
    "CREATE TABLE IF NOT EXISTS xingshi_profiles (user_id INTEGER PRIMARY KEY, city TEXT DEFAULT '', cover_key TEXT, updated_at INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS xingshi_notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, from_user_id INTEGER NOT NULL, type TEXT NOT NULL, video_id INTEGER, text TEXT DEFAULT '', is_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_xs_notif ON xingshi_notifications(user_id, id DESC)",
    "CREATE TABLE IF NOT EXISTS xingshi_live_rooms (id INTEGER PRIMARY KEY AUTOINCREMENT, host_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'live', views INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, ended_at INTEGER)",
    "CREATE TABLE IF NOT EXISTS xingshi_live_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL, user_id INTEGER NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_xs_live_msg ON xingshi_live_messages(room_id, id)",
    "CREATE TABLE IF NOT EXISTS oauth_accounts (provider TEXT NOT NULL, provider_id TEXT NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (provider, provider_id))",
    "CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, provider TEXT NOT NULL, verifier TEXT DEFAULT '', expires_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS xingshi_settings (user_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id,key))",
    "CREATE TABLE IF NOT EXISTS xingshi_dms (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, content TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_xs_dms ON xingshi_dms(to_id,from_id,id)",
    "CREATE TABLE IF NOT EXISTS xingshi_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, video_id INTEGER, target_user_id INTEGER, reason TEXT NOT NULL, created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS xingshi_blocks (blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(blocker_id,blocked_id))",
    "CREATE TABLE IF NOT EXISTS auth_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, channel TEXT NOT NULL, target TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)"
  ];
  if(env.DB.batch) await env.DB.batch(stmts.map(q=>env.DB.prepare(q)));
  else for(const q of stmts) await env.DB.prepare(q).run();
  try{ await env.DB.prepare("ALTER TABLE xingshi_videos ADD COLUMN cover_key TEXT").run(); }catch(e){}
  for(const col of ["visibility TEXT NOT NULL DEFAULT 'public'","location TEXT DEFAULT ''","allow_comment INTEGER NOT NULL DEFAULT 1","filter TEXT DEFAULT ''","source_name TEXT DEFAULT ''","source_url TEXT DEFAULT ''","source_id TEXT","category TEXT DEFAULT ''","cover_url TEXT DEFAULT ''"]){
    try{ await env.DB.prepare("ALTER TABLE xingshi_videos ADD COLUMN "+col).run(); }catch(e){}
  }
  // 手机号+恢复码：只给同库 users 加列，不改星聊原有列/数据，星聊邮箱登录不受影响
  for(const col of ["phone TEXT","recovery_hash TEXT","recovery_salt TEXT"]){
    try{ await env.DB.prepare("ALTER TABLE users ADD COLUMN "+col).run(); }catch(e){}
  }
  try{ await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_xs_videos_source ON xingshi_videos(source_id) WHERE source_id IS NOT NULL AND source_id<>''").run(); }catch(e){}
  try{ await env.DB.prepare("CREATE TABLE IF NOT EXISTS xingshi_sync_state (key TEXT PRIMARY KEY, value TEXT DEFAULT '')").run(); }catch(e){}
  try{ await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL AND phone<>''").run(); }catch(e){}
  schemaReady = true;
}
async function getSettings(env,userId){
  const rows=await env.DB.prepare("SELECT key,value FROM xingshi_settings WHERE user_id=?").bind(userId).all();
  const o={}; (rows.results||[]).forEach(r=>o[r.key]=r.value); return o;
}
async function notify(env, toId, fromId, type, videoId, text){
  if(!toId || toId === fromId) return;
  try{ await env.DB.prepare("INSERT INTO xingshi_notifications (user_id,from_user_id,type,video_id,text,created_at) VALUES (?,?,?,?,?,?)")
    .bind(toId, fromId, type, videoId||null, text||"", now()).run(); }catch(e){}
}

async function authUser(request, env){
  const h = request.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if(!token) return null;
  const row = await env.DB.prepare(
    "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>?").bind(token, now()).first();
  return row || null;
}
async function bodyJson(request){ try{ return await request.json(); }catch(e){ return {}; } }

async function findByAccount(env, account){
  const a = String(account||"").trim();
  if(!a) return null;
  if(a.includes("@")) return env.DB.prepare("SELECT * FROM users WHERE email=?").bind(a.toLowerCase()).first();
  const phone = validPhone(a);
  if(phone) return env.DB.prepare("SELECT * FROM users WHERE phone=?").bind(phone).first();
  return null;
}
async function handleRegister(request, env){
  const b = await bodyJson(request);
  const password = String(b.password||""), name = String(b.name||"").trim().slice(0,40);
  let email = String(b.email||"").trim().toLowerCase();
  let phone = b.phone ? validPhone(b.phone) : "";
  // 也接受 account 单字段（邮箱或手机号自动识别）
  if(!email && !phone && b.account){
    if(String(b.account).includes("@")) email = String(b.account).trim().toLowerCase();
    else phone = validPhone(b.account);
  }
  if(b.phone && !phone) return err("手机号格式不对（大陆 11 位，或带 + 的国际号码）");
  if(email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("邮箱格式不对");
  if(!email && !phone) return err("请填邮箱或手机号");
  if(password.length < 6) return err("密码至少 6 位");
  if(!name) return err("请填昵称");
  if(email){
    const exist = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
    if(exist) return err("这个邮箱已注册，请直接登录（与星聊同账号）");
  }
  if(phone){
    const exist = await env.DB.prepare("SELECT id FROM users WHERE phone=?").bind(phone).first();
    if(exist) return err("这个手机号已注册，请直接用手机号登录");
  }
  const salt = randHex(16), hash = await hashPassword(password, salt);
  let xingyuNo = "", tries = 0;
  while(tries++ < 10){
    xingyuNo = "XY" + Math.floor(100000 + Math.random()*900000);
    const dup = await env.DB.prepare("SELECT id FROM users WHERE xingyu_no=?").bind(xingyuNo).first();
    if(!dup) break;
  }
  // users.email 在星聊同库为 NOT NULL UNIQUE：纯手机号注册用内部占位邮箱，不影响星聊登录
  const storeEmail = email || ("phone_" + phone.replace(/[^0-9]/g,"") + "@phone.xingshi.local");
  const res = await env.DB.prepare(
    "INSERT INTO users (email,phone,pass_hash,salt,name,xingyu_no,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(storeEmail, phone || null, hash, salt, name, xingyuNo, now()).run();
  const user = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(res.meta.last_row_id).first();
  const recoveryCode = await setRecovery(env, user.id);
  user.recovery_hash = "set";
  return json({ ok:true, token: await newSession(env, user.id), user: meUser(user), recovery_code: recoveryCode,
    recovery_hint:"请保存恢复码：忘记密码时用它重置，恢复码只显示这一次" });
}
async function newSession(env, userId){
  const token = randHex(32);
  await env.DB.prepare("INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)")
    .bind(token, userId, now() + 30*24*3600*1000).run();
  return token;
}
async function handleLogin(request, env){
  const b = await bodyJson(request);
  const account = b.account || b.email || b.phone || "";
  const password = String(b.password||"");
  if(account && !String(account).includes("@") && !validPhone(account)) return err("手机号格式不对（大陆 11 位，或带 + 的国际号码）");
  const user = await findByAccount(env, account);
  if(!user) return err("账号不存在，请先注册", 401);
  const hash = await hashPassword(password, user.salt);
  if(hash !== user.pass_hash) return err("密码不对", 401);
  return json({ ok:true, token: await newSession(env, user.id), user: meUser(user) });
}
// 找回密码第一步：邮件/短信服务已配置则真发 6 位验证码；未配置诚实告知用注册恢复码重置
async function handleForgot(request, env){
  const b = await bodyJson(request);
  const account = String(b.account || b.email || b.phone || "").trim();
  const isEmail = account.includes("@");
  if(!isEmail && !validPhone(account)) return err("请填正确的邮箱或手机号");
  const user = await findByAccount(env, account);
  const canSend = isEmail ? mailConfigured(env) : smsConfigured(env);
  if(user && canSend){
    const code = String(Math.floor(100000 + Math.random()*900000));
    await env.DB.prepare("INSERT INTO auth_codes (user_id,channel,target,code_hash,expires_at,created_at) VALUES (?,?,?,?,?,?)")
      .bind(user.id, isEmail?"email":"sms", isEmail?account.toLowerCase():validPhone(account),
        await sha256Hex(user.id+":"+code), now()+10*60*1000, now()).run();
    try{
      if(isEmail) await sendEmailCode(env, account.toLowerCase(), code);
      else await sendSmsCode(env, validPhone(account), code);
    }catch(e){ return err(e.message+"，也可以用注册恢复码重置", 502); }
    return json({ ok:true, method:"code", message:"验证码已发送到你的"+(isEmail?"邮箱":"手机")+"，10 分钟内有效" });
  }
  return json({ ok:true, method:"recovery_code",
    message:(isEmail?"邮箱":"短信")+"验证码服务还没开通：请用注册时保存的恢复码重置密码（恢复码在注册成功时显示过一次）" });
}
// 找回密码第二步：验证码或恢复码任一正确即可重置，重置后旧登录全部失效并换新恢复码
async function handleReset(request, env){
  const b = await bodyJson(request);
  const account = b.account || b.email || b.phone || "";
  const code = String(b.code || b.recovery_code || "").trim();
  const password = String(b.new_password || b.password || "");
  if(password.length < 6) return err("新密码至少 6 位");
  if(!code) return err("请填验证码或恢复码");
  const user = await findByAccount(env, account);
  if(!user) return err("账号不存在", 404);
  let okCode = await checkRecovery(user, code);
  if(!okCode && /^\d{6}$/.test(code)){
    const row = await env.DB.prepare(
      "SELECT * FROM auth_codes WHERE user_id=? AND used=0 AND expires_at>? ORDER BY id DESC LIMIT 1")
      .bind(user.id, now()).first();
    if(row && row.attempts < 5){
      if((await sha256Hex(user.id+":"+code)) === row.code_hash){
        okCode = true;
        await env.DB.prepare("UPDATE auth_codes SET used=1 WHERE id=?").bind(row.id).run();
      }else{
        await env.DB.prepare("UPDATE auth_codes SET attempts=attempts+1 WHERE id=?").bind(row.id).run();
      }
    }
  }
  if(!okCode) return err("验证码或恢复码不对（验证码 10 分钟内有效）", 401);
  const salt = randHex(16), hash = await hashPassword(password, salt);
  await env.DB.prepare("UPDATE users SET pass_hash=?, salt=? WHERE id=?").bind(hash, salt, user.id).run();
  await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id).run();
  const recoveryCode = await setRecovery(env, user.id);
  return json({ ok:true, message:"密码已重置，请用新密码登录", recovery_code: recoveryCode,
    recovery_hint:"这是新的恢复码，请保存好，旧恢复码已作废" });
}
// 登录后改密码：验旧密码，改后其他设备旧会话失效，当前会话保留
async function handleChangePassword(request, env, user){
  const b = await bodyJson(request);
  const oldPass = String(b.old_password || b.current_password || "");
  const newPass = String(b.new_password || b.password || "");
  const confirm = String(b.confirm_password || b.confirm || "");
  if(!oldPass) return err("请填旧密码");
  if(newPass.length < 6) return err("新密码至少 6 位");
  if(confirm && confirm !== newPass) return err("两次输入的新密码不一样");
  if(newPass === oldPass) return err("新密码不能和旧密码一样");
  const oldHash = await hashPassword(oldPass, user.salt);
  if(oldHash !== user.pass_hash) return err("旧密码不对", 401);
  const salt = randHex(16), hash = await hashPassword(newPass, salt);
  await env.DB.prepare("UPDATE users SET pass_hash=?, salt=? WHERE id=?").bind(hash, salt, user.id).run();
  const h = request.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  await env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND token<>?").bind(user.id, token).run();
  return json({ ok:true, message:"密码已修改，其他设备已退出登录，当前设备保持登录" });
}


// ---- 各大平台账号登录 OAuth ----
// 每个平台需 song 在该平台开发者后台申请应用，把 Client ID/Secret 配到 Worker 环境变量（Secret）后才真开通；
// 未配置时入口显示「待开通」并诚实提示，绝不假登录。申请地址与回调地址见 /oauth-setup 说明页。
const OAUTH_PROVIDERS = {
  google:   { label:"Google", icon:"G", idEnv:["GOOGLE_CLIENT_ID"], secretEnv:["GOOGLE_CLIENT_SECRET"], apply:"https://console.cloud.google.com/apis/credentials", note:"Google Cloud 控制台建 OAuth 客户端（Web），免费" },
  github:   { label:"GitHub", icon:"🐙", idEnv:["GITHUB_CLIENT_ID"], secretEnv:["GITHUB_CLIENT_SECRET"], apply:"https://github.com/settings/developers", note:"GitHub Settings→Developer settings→OAuth Apps，免费" },
  x:        { label:"X", icon:"𝕏", idEnv:["X_CLIENT_ID","TWITTER_CLIENT_ID"], secretEnv:["X_CLIENT_SECRET","TWITTER_CLIENT_SECRET"], apply:"https://developer.x.com/en/portal/dashboard", note:"X Developer Portal 建 App 开 OAuth 2.0" },
  facebook: { label:"Facebook", icon:"f", idEnv:["FACEBOOK_CLIENT_ID","FACEBOOK_APP_ID"], secretEnv:["FACEBOOK_CLIENT_SECRET","FACEBOOK_APP_SECRET"], apply:"https://developers.facebook.com/apps", note:"Meta for Developers 建应用加 Facebook 登录" },
  wechat:   { label:"微信", icon:"💬", idEnv:["WECHAT_APP_ID","WECHAT_CLIENT_ID"], secretEnv:["WECHAT_APP_SECRET","WECHAT_CLIENT_SECRET"], apply:"https://open.weixin.qq.com", note:"微信开放平台网站应用，需企业资质审核" },
  douyin:   { label:"抖音", icon:"🎵", idEnv:["DOUYIN_CLIENT_KEY","DOUYIN_CLIENT_ID"], secretEnv:["DOUYIN_CLIENT_SECRET"], apply:"https://developer.open-douyin.com", note:"抖音开放平台网站应用，需资质审核" },
  qq:       { label:"QQ", icon:"🐧", idEnv:["QQ_APP_ID","QQ_CLIENT_ID"], secretEnv:["QQ_APP_KEY","QQ_CLIENT_SECRET"], apply:"https://connect.qq.com", note:"QQ 互联创建网站应用" },
  weibo:    { label:"微博", icon:"👁", idEnv:["WEIBO_APP_KEY","WEIBO_CLIENT_ID"], secretEnv:["WEIBO_APP_SECRET","WEIBO_CLIENT_SECRET"], apply:"https://open.weibo.com", note:"微博开放平台创建网站应用" },
  xiaohongshu:{ label:"小红书", icon:"📕", idEnv:["XIAOHONGSHU_CLIENT_ID"], secretEnv:["XIAOHONGSHU_CLIENT_SECRET"], apply:"https://open.xiaohongshu.com", note:"小红书开放平台目前以小程序/商家应用为主，未公开网站账号 OAuth 登录接口；需向平台申请开通后才能真登录，现在不假登录。分享可复制链接去小红书粘贴发布。", noPublicOAuth:true },
  xigua:    { label:"西瓜视频", icon:"🍉", idEnv:["XIGUA_CLIENT_ID"], secretEnv:["XIGUA_CLIENT_SECRET"], apply:"https://developer.open-douyin.com", note:"西瓜视频是字节跳动旗下，账号与抖音/今日头条互通，没有独立网站 OAuth 登录；开通抖音登录后可用抖音账号登录星视。分享可复制链接去西瓜粘贴。", noPublicOAuth:true }
};
function oauthCreds(env, key){
  const c = OAUTH_PROVIDERS[key]; if(!c) return null;
  const id = c.idEnv.map(k=>env[k]).find(Boolean), secret = c.secretEnv.map(k=>env[k]).find(Boolean);
  if(c.noPublicOAuth) return null;
  return (id && secret) ? { id, secret } : null;
}
function oauthRedirectUri(request, key){ return new URL(request.url).origin + "/api/auth/oauth/" + key + "/callback"; }
function b64url(buf){ return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,""); }
async function oauthStart(request, env, key){
  const c = OAUTH_PROVIDERS[key];
  if(!c) return err("不支持这个平台", 404);
  const creds = oauthCreds(env, key);
  if(!creds) return oauthPendingPage(key);
  const state = randHex(16);
  let verifier = "", challenge = "";
  if(key === "x"){ verifier = b64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
    challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))); }
  await env.DB.prepare("INSERT INTO oauth_states (state,provider,verifier,expires_at) VALUES (?,?,?,?)")
    .bind(state, key, verifier, now()+10*60*1000).run();
  const ru = encodeURIComponent(oauthRedirectUri(request, key));
  const urls = {
    google: "https://accounts.google.com/o/oauth2/v2/auth?client_id="+creds.id+"&redirect_uri="+ru+"&response_type=code&scope="+encodeURIComponent("openid email profile")+"&state="+state,
    github: "https://github.com/login/oauth/authorize?client_id="+creds.id+"&redirect_uri="+ru+"&scope="+encodeURIComponent("read:user user:email")+"&state="+state,
    x: "https://twitter.com/i/oauth2/authorize?response_type=code&client_id="+creds.id+"&redirect_uri="+ru+"&scope="+encodeURIComponent("tweet.read users.read")+"&state="+state+"&code_challenge="+challenge+"&code_challenge_method=S256",
    facebook: "https://www.facebook.com/v19.0/dialog/oauth?client_id="+creds.id+"&redirect_uri="+ru+"&response_type=code&scope="+encodeURIComponent("email,public_profile")+"&state="+state,
    wechat: "https://open.weixin.qq.com/connect/qrconnect?appid="+creds.id+"&redirect_uri="+ru+"&response_type=code&scope=snsapi_login&state="+state+"#wechat_redirect",
    douyin: "https://open.douyin.com/platform/oauth/connect?client_key="+creds.id+"&response_type=code&scope=user_info&redirect_uri="+ru+"&state="+state,
    qq: "https://graph.qq.com/oauth2.0/authorize?response_type=code&client_id="+creds.id+"&redirect_uri="+ru+"&scope=get_user_info&state="+state,
    weibo: "https://api.weibo.com/oauth2/authorize?client_id="+creds.id+"&response_type=code&redirect_uri="+ru+"&state="+state
  };
  return Response.redirect(urls[key], 302);
}
function oauthPendingPage(key){
  const c = OAUTH_PROVIDERS[key];
  const html = "<!doctype html><html lang=zh><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>"+c.label+" 登录待开通 · 星视</title></head>"+
  "<body style='font-family:sans-serif;background:#0b1530;color:#fff;padding:28px;line-height:1.8'><h2>"+c.icon+" "+c.label+" 登录待开通</h2>"+
  "<p>星视这边对接已做好，还差在 "+c.label+" 开发者后台申请应用、把密钥配到服务器，配好就能真登录。现在不能假登录。</p>"+
  "<p>申请地址：<a style='color:#ffd76a' href='"+c.apply+"'>"+c.apply+"</a><br>"+c.note+"</p>"+
  "<p>回调地址填：<br><code style='color:#ffd76a'>https://xingshi.szxfuyin.com/api/auth/oauth/"+key+"/callback</code></p>"+
  "<p>环境变量："+c.idEnv[0]+" / "+c.secretEnv[0]+"</p>"+
  "<p><a style='color:#ffd76a' href='/oauth-setup'>看全部平台开通说明</a> · <a style='color:#ffd76a' href='/'>回星视用邮箱登录</a></p></body></html>";
  return new Response(html, { status:503, headers:{ "content-type":"text/html; charset=utf-8" } });
}
function oauthSetupPage(request, env){
  const origin = new URL(request.url).origin;
  const rows = Object.keys(OAUTH_PROVIDERS).map(k=>{ const c=OAUTH_PROVIDERS[k], on=!!oauthCreds(env,k);
    return "<tr><td>"+c.icon+" "+c.label+"</td><td>"+(on?"✅ 已开通":"⏳ 待开通")+"</td><td><a href='"+c.apply+"'>申请</a></td><td><code>"+origin+"/api/auth/oauth/"+k+"/callback</code></td><td>"+c.idEnv[0]+"<br>"+c.secretEnv[0]+"</td><td>"+c.note+"</td></tr>"; }).join("");
  const html = "<!doctype html><html lang=zh><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>各大平台登录开通说明 · 星视</title>"+
  "<style>body{font-family:sans-serif;background:#0b1530;color:#fff;padding:20px;line-height:1.7}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border:1px solid #355;padding:8px;vertical-align:top}a{color:#ffd76a}code{color:#9fe8ff;word-break:break-all}</style></head><body>"+
  "<h2>星视 · 各大平台账号登录开通说明</h2><p>每个平台：点「申请」在该平台开发者后台建网站应用，回调地址填下表对应地址，拿到 Client ID/Secret 后配到 Cloudflare Worker xingshi-server 的环境变量（Secret），配好自动开通真登录，授权后自动建号并与星聊同账号。密钥不要发聊天里。</p>"+
  "<table><tr><th>平台</th><th>状态</th><th>申请地址</th><th>回调地址</th><th>环境变量</th><th>说明</th></tr>"+rows+"</table>"+
  "<p><a href='/'>回星视</a></p></body></html>";
  return new Response(html, { headers:{ "content-type":"text/html; charset=utf-8" } });
}
async function fetchJson(url, opts){ const r = await fetch(url, opts||{}); const t = await r.text();
  try{ return JSON.parse(t); }catch(e){ return { _text:t }; } }
async function oauthProfile(request, env, key, code, verifier){
  const creds = oauthCreds(env, key), ru = oauthRedirectUri(request, key);
  const form = o => ({ method:"POST", headers:{ "content-type":"application/x-www-form-urlencoded", accept:"application/json" }, body:new URLSearchParams(o).toString() });
  if(key === "google"){
    const t = await fetchJson("https://oauth2.googleapis.com/token", form({ code, client_id:creds.id, client_secret:creds.secret, redirect_uri:ru, grant_type:"authorization_code" }));
    if(!t.access_token) throw new Error("Google 换令牌失败");
    const u = await fetchJson("https://openidconnect.googleapis.com/v1/userinfo", { headers:{ authorization:"Bearer "+t.access_token } });
    return { id:String(u.sub), name:u.name||"Google用户", email:u.email||"" };
  }
  if(key === "github"){
    const t = await fetchJson("https://github.com/login/oauth/access_token", form({ code, client_id:creds.id, client_secret:creds.secret, redirect_uri:ru }));
    if(!t.access_token) throw new Error("GitHub 换令牌失败");
    const h = { authorization:"Bearer "+t.access_token, "user-agent":"xingshi", accept:"application/vnd.github+json" };
    const u = await fetchJson("https://api.github.com/user", { headers:h });
    let email = u.email || "";
    if(!email){ const es = await fetchJson("https://api.github.com/user/emails", { headers:h });
      if(Array.isArray(es)){ const p = es.find(e=>e.primary&&e.verified) || es[0]; if(p) email = p.email; } }
    return { id:String(u.id), name:u.name||u.login||"GitHub用户", email };
  }
  if(key === "x"){
    const basic = btoa(creds.id+":"+creds.secret);
    const t = await fetchJson("https://api.twitter.com/2/oauth2/token", { method:"POST",
      headers:{ "content-type":"application/x-www-form-urlencoded", authorization:"Basic "+basic },
      body:new URLSearchParams({ code, grant_type:"authorization_code", redirect_uri:ru, code_verifier:verifier }).toString() });
    if(!t.access_token) throw new Error("X 换令牌失败");
    const u = await fetchJson("https://api.twitter.com/2/users/me", { headers:{ authorization:"Bearer "+t.access_token } });
    if(!u.data) throw new Error("X 取资料失败");
    return { id:String(u.data.id), name:u.data.name||u.data.username||"X用户", email:"" };
  }
  if(key === "facebook"){
    const t = await fetchJson("https://graph.facebook.com/v19.0/oauth/access_token?client_id="+creds.id+"&client_secret="+creds.secret+"&redirect_uri="+encodeURIComponent(ru)+"&code="+encodeURIComponent(code));
    if(!t.access_token) throw new Error("Facebook 换令牌失败");
    const u = await fetchJson("https://graph.facebook.com/me?fields=id,name,email&access_token="+t.access_token);
    return { id:String(u.id), name:u.name||"Facebook用户", email:u.email||"" };
  }
  if(key === "wechat"){
    const t = await fetchJson("https://api.weixin.qq.com/sns/oauth2/access_token?appid="+creds.id+"&secret="+creds.secret+"&code="+encodeURIComponent(code)+"&grant_type=authorization_code");
    if(!t.access_token) throw new Error("微信换令牌失败");
    const u = await fetchJson("https://api.weixin.qq.com/sns/userinfo?access_token="+t.access_token+"&openid="+t.openid);
    return { id:String(u.unionid||u.openid||t.openid), name:u.nickname||"微信用户", email:"" };
  }
  if(key === "douyin"){
    const t = await fetchJson("https://open.douyin.com/oauth/access_token/", { method:"POST", headers:{ "content-type":"application/json" },
      body:JSON.stringify({ client_key:creds.id, client_secret:creds.secret, code, grant_type:"authorization_code" }) });
    const d = t.data || t;
    if(!d.access_token) throw new Error("抖音换令牌失败");
    const u = await fetchJson("https://open.douyin.com/oauth/userinfo/", { method:"POST", headers:{ "content-type":"application/json" },
      body:JSON.stringify({ access_token:d.access_token, open_id:d.open_id }) });
    const ud = (u.data||u);
    return { id:String(ud.open_id||d.open_id), name:ud.nickname||"抖音用户", email:"" };
  }
  if(key === "qq"){
    const t = await fetchJson("https://graph.qq.com/oauth2.0/token?grant_type=authorization_code&client_id="+creds.id+"&client_secret="+creds.secret+"&code="+encodeURIComponent(code)+"&redirect_uri="+encodeURIComponent(ru)+"&fmt=json");
    if(!t.access_token) throw new Error("QQ 换令牌失败");
    const o = await fetchJson("https://graph.qq.com/oauth2.0/me?access_token="+t.access_token+"&fmt=json");
    const u = await fetchJson("https://graph.qq.com/user/get_user_info?access_token="+t.access_token+"&oauth_consumer_key="+creds.id+"&openid="+o.openid);
    return { id:String(o.openid), name:u.nickname||"QQ用户", email:"" };
  }
  if(key === "weibo"){
    const t = await fetchJson("https://api.weibo.com/oauth2/access_token", form({ client_id:creds.id, client_secret:creds.secret, grant_type:"authorization_code", code, redirect_uri:ru }));
    if(!t.access_token) throw new Error("微博换令牌失败");
    const u = await fetchJson("https://api.weibo.com/2/users/show.json?access_token="+t.access_token+"&uid="+t.uid);
    return { id:String(t.uid), name:u.screen_name||"微博用户", email:"" };
  }
  throw new Error("不支持这个平台");
}
async function oauthCallback(request, env, key){
  const url = new URL(request.url);
  const code = url.searchParams.get("code")||"", state = url.searchParams.get("state")||"";
  if(url.searchParams.get("error")) return Response.redirect(url.origin+"/#oauth_error="+encodeURIComponent("已取消授权"), 302);
  if(!oauthCreds(env, key)) return oauthPendingPage(key);
  const st = await env.DB.prepare("SELECT * FROM oauth_states WHERE state=? AND provider=? AND expires_at>?").bind(state, key, now()).first();
  if(!code || !st) return Response.redirect(url.origin+"/#oauth_error="+encodeURIComponent("授权已过期，请重新登录"), 302);
  await env.DB.prepare("DELETE FROM oauth_states WHERE state=?").bind(state).run();
  try{
    const prof = await oauthProfile(request, env, key, code, st.verifier||"");
    let user = null;
    const link = await env.DB.prepare("SELECT user_id FROM oauth_accounts WHERE provider=? AND provider_id=?").bind(key, prof.id).first();
    if(link) user = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(link.user_id).first();
    if(!user && prof.email) user = await env.DB.prepare("SELECT * FROM users WHERE email=?").bind(prof.email.toLowerCase()).first();
    if(!user){
      const email = (prof.email||"").toLowerCase() || (key+"_"+prof.id.replace(/[^A-Za-z0-9_.-]/g,"")+"@oauth.xingshi.local");
      const salt = randHex(16), hash = await hashPassword(randHex(24), salt);
      let xingyuNo = "", tries = 0;
      while(tries++ < 10){ xingyuNo = "XY" + Math.floor(100000 + Math.random()*900000);
        const dup = await env.DB.prepare("SELECT id FROM users WHERE xingyu_no=?").bind(xingyuNo).first(); if(!dup) break; }
      const res = await env.DB.prepare("INSERT INTO users (email,pass_hash,salt,name,xingyu_no,created_at) VALUES (?,?,?,?,?,?)")
        .bind(email, hash, salt, String(prof.name||"星视用户").slice(0,40), xingyuNo, now()).run();
      user = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(res.meta.last_row_id).first();
    }
    await env.DB.prepare("INSERT OR IGNORE INTO oauth_accounts (provider,provider_id,user_id,created_at) VALUES (?,?,?,?)")
      .bind(key, prof.id, user.id, now()).run();
    const token = await newSession(env, user.id);
    return Response.redirect(url.origin+"/#oauth_token="+token, 302);
  }catch(e){
    return Response.redirect(url.origin+"/#oauth_error="+encodeURIComponent(e.message||"平台登录失败"), 302);
  }
}

// ---- 分片上传（与星聊 media_files/media_chunks 同表） ----
async function handleUploadInit(request, env, user){
  const b = await bodyJson(request);
  const size = parseInt(b.size,10)||0, mime = String(b.mime||"").slice(0,100);
  if(size <= 0) return err("文件为空");
  if(size > MAX_FILE) return err("单文件上限 200MB，长视频请先压缩再发");
  if(MIME_OK.indexOf(mime) < 0) return err("只支持 MP4/WebM/MOV 视频和 JPG/PNG/WebP/GIF 图片");
  const key = "xs_" + user.id + "_" + randHex(12);
  const parts = Math.ceil(size / PART_SIZE);
  await env.DB.prepare("INSERT INTO media_files (media_key,user_id,filename,mime,total_size,part_size,parts,status,created_at) VALUES (?,?,?,?,?,?,?,'uploading',?)")
    .bind(key, user.id, String(b.filename||"").slice(0,200), mime, size, PART_SIZE, parts, now()).run();
  return json({ ok:true, upload_id:key, media_key:key, part_size:PART_SIZE, parts });
}
async function handleUploadPart(request, env, user, key, partNo){
  const buf = new Uint8Array(await request.arrayBuffer());
  if(buf.length === 0 || buf.length > PART_SIZE) return err("分片大小不对");
  // 一条 SQL 完成归属校验+写入（旧版每片先 SELECT 再 INSERT，两次 D1 往返）
  const r = await env.DB.prepare(
    "INSERT OR REPLACE INTO media_chunks (media_key,part_number,data,size) SELECT ?,?,?,? " +
    "WHERE EXISTS (SELECT 1 FROM media_files WHERE media_key=? AND user_id=? AND status='uploading' AND ? BETWEEN 1 AND parts AND ?<=part_size)")
    .bind(key, partNo, buf, buf.length, key, user.id, partNo, buf.length).run();
  if(!r.meta || !r.meta.changes) return err("上传会话不存在或分片序号不对", 404);
  return json({ ok:true, part:partNo });
}
async function handleUploadComplete(env, user, key){
  const f = await env.DB.prepare("SELECT * FROM media_files WHERE media_key=? AND user_id=?").bind(key, user.id).first();
  if(!f) return err("上传会话不存在", 404);
  if(f.status === "done") return json({ ok:true, media_key:key, media_url:"/media/"+key });
  const c = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS total FROM media_chunks WHERE media_key=?").bind(key).first();
  if(c.n !== f.parts || c.total !== f.total_size) return err("分片还没传完（"+c.n+"/"+f.parts+"），请重试");
  await env.DB.prepare("UPDATE media_files SET status='done' WHERE media_key=?").bind(key).run();
  return json({ ok:true, media_key:key, media_url:"/media/"+key });
}
async function handleMedia(request, env, key){
  const f = await env.DB.prepare("SELECT * FROM media_files WHERE media_key=? AND status='done'").bind(key).first();
  if(!f) return err("媒体不存在", 404);
  const total = f.total_size, partSize = f.part_size;
  let start = 0, end = total - 1, status = 200;
  const range = request.headers.get("range") || "";
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if(m && (m[1] || m[2])){
    if(m[1]) start = parseInt(m[1],10);
    if(m[2]) end = Math.min(parseInt(m[2],10), total-1);
    if(!m[1] && m[2]){ start = Math.max(0, total - parseInt(m[2],10)); end = total-1; }
    if(start > end || start >= total) return new Response(null, { status:416, headers:{ "content-range":"bytes */"+total } });
    status = 206;
  }
  const firstPart = Math.floor(start/partSize)+1, lastPart = Math.floor(end/partSize)+1;
  let part = firstPart;
  const stream = new ReadableStream({
    async pull(controller){
      if(part > lastPart){ controller.close(); return; }
      const row = await env.DB.prepare("SELECT data FROM media_chunks WHERE media_key=? AND part_number=?").bind(key, part).first();
      if(!row){ controller.error(new Error("chunk missing")); return; }
      let data = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
      const partStart = (part-1)*partSize;
      const s = Math.max(0, start - partStart), e = Math.min(data.length, end - partStart + 1);
      controller.enqueue(data.slice(s, e));
      part++;
    }
  });
  const headers = { "content-type": f.mime||"application/octet-stream", "accept-ranges":"bytes",
    "content-length": String(end-start+1), "cache-control":"public, max-age=86400" };
  if(status === 206) headers["content-range"] = "bytes "+start+"-"+end+"/"+total;
  return new Response(stream, { status, headers });
}

// ---- 视频 ----
function videoOut(v){
  return { id:v.id, title:v.title, caption:v.caption||"", tags:(v.tags||"").split(",").filter(Boolean),
    bible_ref:v.bible_ref||"", effect:v.effect||"", media_type:v.media_type,
    media_url: v.media_key ? "/media/"+v.media_key : (v.external_url ? "/api/proxy/video?src="+encodeURIComponent(v.external_url) : null), cover_url: v.cover_key ? "/media/"+v.cover_key : (v.cover_url||null),
    source_name:v.source_name||'', source_url:v.source_url||'', category:v.category||'',
    external: !!v.external_url, visibility:v.visibility||'public', location:v.location||'', allow_comment:v.allow_comment==null?true:!!v.allow_comment, filter:v.filter||'', views:v.views||0, shares:v.shares||0, created_at:v.created_at,
    like_count:v.like_count||0, comment_count:v.comment_count||0, favorite_count:v.favorite_count||0,
    liked:!!v.liked, favorited:!!v.favorited, following_author:!!v.following_author,
    author:{ id:v.author_id, name:v.author_name, xingyu_no:v.author_no, city:v.author_city||"", name_style:v.author_style||"rainbow",
      level:levelOf(v.author_xp||0), medals:medalsOf(v.author_xp||0),
      avatar_url: v.author_avatar ? "/media/"+v.author_avatar : null } };
}
const VIDEO_SELECT =
  "SELECT v.*, u.id AS author_id, u.name AS author_name, u.xingyu_no AS author_no, u.name_style AS author_style, u.xp AS author_xp, u.avatar_key AS author_avatar, ap.city AS author_city," +
  " (SELECT COUNT(*) FROM xingshi_likes l WHERE l.video_id=v.id) AS like_count," +
  " (SELECT COUNT(*) FROM xingshi_comments c WHERE c.video_id=v.id) AS comment_count," +
  " (SELECT COUNT(*) FROM xingshi_favorites fv WHERE fv.video_id=v.id) AS favorite_count," +
  " EXISTS(SELECT 1 FROM xingshi_likes l2 WHERE l2.video_id=v.id AND l2.user_id=?) AS liked," +
  " EXISTS(SELECT 1 FROM xingshi_favorites fv2 WHERE fv2.video_id=v.id AND fv2.user_id=?) AS favorited," +
  " EXISTS(SELECT 1 FROM xingshi_follows fo WHERE fo.follower_id=? AND fo.followee_id=v.user_id) AS following_author" +
  " FROM xingshi_videos v JOIN users u ON u.id=v.user_id LEFT JOIN xingshi_profiles ap ON ap.user_id=v.user_id";


// ---- 合法公开片源自动推流（国内+国外，只接公开馆藏/CC，不接盗版）----
// 蒸馏 GitHub 开源推流架构（只学思路不复制代码）：PeerTube(AGPL-3.0) 联邦视频流、
// Owncast(MIT) 直播推流、SRS(MIT) RTMP/HLS 媒体服务器、Loops(AGPL-3.0) 竖屏信息流、
// hls.js(Apache-2.0)/Video.js(Apache-2.0) 播放器思路；星视原创实现公开源同步+自有域名代理播放。
const PUBLIC_SOURCES = [
  { category:"福音圣经", tags:"福音,圣经,公开馆藏", q:"mediatype:movies AND (title:(bible) OR title:(gospel) OR title:(jesus) OR title:(hymn) OR title:(church) OR title:(prayer)) AND licenseurl:*publicdomain*" },
  { category:"国内影像", tags:"中国,国内,公开馆藏", q:"mediatype:movies AND (title:(china) OR title:(chinese)) AND licenseurl:*publicdomain*" },
  { category:"美食生活", tags:"美食,生活,烹饪,公开馆藏", q:"mediatype:movies AND (title:(cooking) OR title:(food) OR title:(kitchen) OR title:(recipe)) AND licenseurl:*publicdomain*" },
  { category:"旅行风光", tags:"旅行,风光,公开馆藏", q:"mediatype:movies AND (title:(travel) OR title:(journey) OR title:(tour)) AND licenseurl:*publicdomain*" },
  { category:"音乐艺术", tags:"音乐,艺术,公开馆藏", q:"mediatype:movies AND (title:(music) OR title:(concert) OR title:(song)) AND licenseurl:*publicdomain*" },
  { category:"动画卡通", tags:"动画,卡通,公开馆藏", q:"mediatype:movies AND (title:(cartoon) OR title:(animation)) AND licenseurl:*publicdomain*" },
  { category:"经典电影", tags:"电影,经典,公开馆藏", q:"mediatype:movies AND collection:prelinger" },
  { category:"自然动物", tags:"自然,动物,公开馆藏", q:"mediatype:movies AND (title:(nature) OR title:(ocean) OR title:(animals) OR title:(garden) OR title:(wildlife)) AND licenseurl:*publicdomain*" },
  { category:"科技探索", tags:"科技,科学,公开馆藏", q:"mediatype:movies AND (title:(science) OR title:(technology) OR title:(invention)) AND licenseurl:*publicdomain*" },
  { category:"太空探索", tags:"太空,NASA,公开馆藏", q:"mediatype:movies AND collection:nasa" },
  { category:"体育健康", tags:"体育,健康,公开馆藏", q:"mediatype:movies AND (title:(sports) OR title:(health) OR title:(exercise)) AND licenseurl:*publicdomain*" },
  { category:"节日祝福", tags:"圣诞,节日,祝福,公开馆藏", q:"mediatype:movies AND title:(christmas) AND licenseurl:*publicdomain*" }
];
const BAD_WORDS = /(nude|sex|porn|adult|erotic|horror|murder|killer|blood bath|bible black|franco|condor|wong kar|in the mood|chairman mao|mao zedong|propaganda)/i;
async function publicUserRow(env){
  let u = await env.DB.prepare("SELECT * FROM users WHERE email=?").bind("archive@public.xingshi.local").first();
  if(u) return u;
  const salt = randHex(16), hash = await hashPassword(randHex(24), salt);
  const res = await env.DB.prepare("INSERT INTO users (email,pass_hash,salt,name,xingyu_no,bio,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind("archive@public.xingshi.local", hash, salt, "星视公开馆藏", "XYGONGKAI", "合法公开片源：Archive.org 公开馆藏 / NASA / Wikimedia Commons，标注来源自动更新", now()).run();
  return env.DB.prepare("SELECT * FROM users WHERE id=?").bind(res.meta.last_row_id).first();
}
function pickArchiveFile(files){
  const cands = (files||[]).filter(f=>/\.(mp4|m4v|webm)$/i.test(f.name||""))
    .map(f=>({ name:f.name, size:parseInt(f.size,10)||0 }))
    .filter(f=>f.size>300000 && f.size<350*1024*1024)
    .sort((a,b)=>a.size-b.size);
  return cands[0] || null;
}
async function syncPublicVideos(env, force){
  const stateRow = await env.DB.prepare("SELECT value FROM xingshi_sync_state WHERE key='public_last'").first().catch(()=>null);
  const last = stateRow ? parseInt(stateRow.value,10)||0 : 0;
  const cntRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM xingshi_videos WHERE source_id IS NOT NULL AND source_id<>''").first();
  if(!force && cntRow && cntRow.n>=12 && now()-last < 6*3600*1000) return { added:0, total:cntRow.n, skipped:true };
  const sys = await publicUserRow(env);
  const page = (Math.floor(now()/86400000) % 4) + 1;
  let added = 0;
  // Cloudflare 免费版子请求上限：每轮同步一半分类轮换，6 小时自动补齐全部
  const grpRow = await env.DB.prepare("SELECT value FROM xingshi_sync_state WHERE key='public_group'").first().catch(()=>null);
  const grp = grpRow ? (parseInt(grpRow.value,10)||0) : 0;
  const sources = PUBLIC_SOURCES.filter((_,i)=> i%2===grp%2);
  await env.DB.prepare("INSERT INTO xingshi_sync_state(key,value) VALUES('public_group',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(grp+1)).run();
  await Promise.all(sources.map(async (src)=>{
    try{
      const params = new URLSearchParams({ q:src.q, rows:"6", page:String(page), output:"json" });
      params.append("fl[]","identifier"); params.append("fl[]","title"); params.append("fl[]","downloads");
      params.append("sort[]","downloads desc");
      const r = await fetch("https://archive.org/advancedsearch.php?"+params.toString(), { headers:{ "user-agent":"Xingshi/3.2 (szxfuyin.com)" } });
      if(!r.ok) return;
      const data = await r.json();
      const docs = (data.response && data.response.docs) || [];
      const metas = await Promise.all(docs.map(async doc=>{
        try{ const mr = await fetch("https://archive.org/metadata/"+encodeURIComponent(doc.identifier||""), { headers:{ "user-agent":"Xingshi/3.2 (szxfuyin.com)" } });
          return mr.ok ? await mr.json() : null; }catch(e){ return null; } }));
      for(let di=0; di<docs.length; di++){
        const doc = docs[di];
        if(added>=48) break;
        const ident = String(doc.identifier||""), title = String(doc.title||ident).slice(0,120);
        if(!ident || BAD_WORDS.test(ident+" "+title)) continue;
        const sid = "archive:"+ident;
        const exist = await env.DB.prepare("SELECT id FROM xingshi_videos WHERE source_id=?").bind(sid).first();
        if(exist) continue;
        const meta = metas[di];
        if(!meta) continue;
        const lic = String((meta.metadata&&meta.metadata.licenseurl)||"");
        if(src.category!=="太空探索" && !/publicdomain|creativecommons\.org\/(licenses\/(by|by-sa|zero)|publicdomain)/i.test(lic)) continue;
        const file = pickArchiveFile(meta.files);
        if(!file) continue;
        const url = "https://archive.org/download/"+encodeURIComponent(ident)+"/"+file.name.split("/").map(encodeURIComponent).join("/");
        await env.DB.prepare("INSERT OR IGNORE INTO xingshi_videos (user_id,title,caption,tags,bible_ref,effect,media_type,external_url,created_at,visibility,location,allow_comment,source_name,source_url,source_id,category,cover_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(sys.id, title, "合法公开片源 · "+src.category+" · 来源 Archive.org 公开馆藏", src.tags, src.category==="福音圣经"?"公开馆藏福音影片":"", "", "video", url, now(), "public", src.category==="国内影像"?"中国":"", 1,
            "Archive.org 公开馆藏", "https://archive.org/details/"+encodeURIComponent(ident), sid, src.category,
            "https://archive.org/services/img/"+encodeURIComponent(ident)).run();
        added++;
      }
    }catch(e){}
  }));
  // Wikimedia Commons（CC 授权，含国内风光）
  for(const wq of [{category:"国内风光",tags:"中国,风光,CC授权",q:"filetype:video Beijing OR Shanghai OR Great Wall OR China landscape", must:/(china|beijing|shanghai|great wall|hong kong|guangzhou|shenzhen|hangzhou|chengdu|xian|中国|北京|上海|长城)/i},
                   {category:"自然动物",tags:"自然,CC授权",q:"filetype:video nature"},
                   {category:"旅行风光",tags:"旅行,风光,CC授权",q:"filetype:video travel landscape"},
                   {category:"美食生活",tags:"美食,CC授权",q:"filetype:video cooking food"},
                   {category:"音乐艺术",tags:"音乐,CC授权",q:"filetype:video music concert"}]){
    if(added>=56) break;
    try{
      const params = new URLSearchParams({ action:"query", format:"json", generator:"search",
        gsrsearch:wq.q, gsrnamespace:"6", gsrlimit:"10", prop:"imageinfo", iiprop:"url|size|mime|extmetadata" });
      const r = await fetch("https://commons.wikimedia.org/w/api.php?"+params.toString(), { headers:{ "user-agent":"Xingshi/3.2 (szxfuyin.com)" } });
      if(!r.ok) continue;
      const data = await r.json();
      const pages = Object.values((data.query&&data.query.pages)||{});
      for(const pg of pages){
        if(added>=56) break;
        const ii = (pg.imageinfo||[])[0]; if(!ii) continue;
        const lic = String(((ii.extmetadata||{}).LicenseShortName||{}).value||"");
        if(!/^(CC0|CC BY|Public domain)/i.test(lic)) continue;
        if(!/video\/(mp4|webm)/.test(ii.mime||"") || !ii.size || ii.size>90*1024*1024 || ii.size<300000) continue;
        const sid = "commons:"+pg.pageid;
        const exist = await env.DB.prepare("SELECT id FROM xingshi_videos WHERE source_id=?").bind(sid).first();
        if(exist) continue;
        const title = String(pg.title||"").replace(/^File:/,"").replace(/\.[a-z0-9]+$/i,"").slice(0,120);
        if(BAD_WORDS.test(title)) continue;
        if(wq.must && !wq.must.test(title)) continue;
        await env.DB.prepare("INSERT OR IGNORE INTO xingshi_videos (user_id,title,caption,tags,media_type,external_url,created_at,visibility,allow_comment,source_name,source_url,source_id,category,cover_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(sys.id, title, "合法公开片源 · "+wq.category+" · 来源 Wikimedia Commons（"+lic+"）", wq.tags, "video", ii.url, now(), "public", 1,
            "Wikimedia Commons · "+lic, ii.descriptionurl||"", sid, wq.category, "").run();
        added++;
      }
    }catch(e){}
  }
  await env.DB.prepare("INSERT INTO xingshi_sync_state(key,value) VALUES('public_last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(now())).run();
  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM xingshi_videos WHERE source_id IS NOT NULL AND source_id<>''").first();
  return { added, total: total?total.n:0 };
}

async function handleFeed(env, user, params, ctx){
  const tab = params.get("tab")||"foryou", q = (params.get("q")||"").trim(), tag = (params.get("tag")||"").trim();
  const limit = Math.min(30, Math.max(1, parseInt(params.get("limit"),10)||10));
  const uid = user ? user.id : 0;
  let where = " WHERE (COALESCE(v.visibility,'public')='public' OR v.user_id=?)", binds = [uid, uid, uid, uid];
  if(tab === "following"){
    if(!user) return err("登录后才能看关注流", 401);
    where += " AND v.user_id IN (SELECT followee_id FROM xingshi_follows WHERE follower_id=?)"; binds.push(uid);
  }
  if(tab === "city"){
    if(!user) return err("登录后才能看同城", 401);
    const me = await env.DB.prepare("SELECT city FROM xingshi_profiles WHERE user_id=?").bind(uid).first();
    if(me && me.city){ where += " AND ap.city=?"; binds.push(me.city); }
    else { where += " AND 1=0"; } // 没设城市：同城先推合法公开片源，设城市后优先同城
  }
  if(q){ where += " AND (v.title LIKE ? OR v.caption LIKE ? OR v.tags LIKE ? OR u.name LIKE ?)"; const like="%"+q+"%"; binds.push(like,like,like,like); }
  if(tag){ where += " AND v.tags LIKE ?"; binds.push("%"+tag+"%"); }
  // 推荐排序：互动加权 + 新鲜度（蒸馏 Loops For You 思路，原创权重）
  const order = (tab === "following" || tab === "city") ? " ORDER BY v.id DESC"
    : " ORDER BY (like_count*3 + comment_count*2 + favorite_count*2 + v.shares*4 + v.views*0.05 - (CAST(? AS INTEGER)-v.created_at)/3600000.0*0.5) DESC, v.id DESC";
  if(tab !== "following" && tab !== "city") binds.push(now());
  binds.push(limit);
  let rows = await env.DB.prepare(VIDEO_SELECT + where + order + " LIMIT ?").bind(...binds).all();
  let videos = rows.results||[];
  // 公开片源自动更新：流为空先同步再查；不为空后台刷新（6 小时一次）
  if(!q && !tag){
    if(videos.length===0){ try{ await syncPublicVideos(env,false); }catch(e){}
      rows = await env.DB.prepare(VIDEO_SELECT + where + order + " LIMIT ?").bind(...binds).all();
      videos = rows.results||[];
    } else if(ctx && ctx.waitUntil){ ctx.waitUntil(syncPublicVideos(env,false).catch(()=>{})); }
  }
  // 同城/关注没内容时用合法公开片源补流，保证有视频可看（标注来源分类）
  let supplemented = false;
  if((tab==="city"||tab==="following") && videos.length<limit && !q && !tag){
    const have = new Set(videos.map(v=>v.id));
    const extra = await env.DB.prepare(VIDEO_SELECT +
      " WHERE COALESCE(v.visibility,'public')='public' AND v.source_id IS NOT NULL AND v.source_id<>'' ORDER BY v.id DESC LIMIT ?")
      .bind(uid,uid,uid,limit).all();
    for(const v of (extra.results||[])){ if(videos.length>=limit) break; if(!have.has(v.id)){ videos.push(v); supplemented=true; } }
  }
  return json({ ok:true, tab, supplemented, videos:videos.map(videoOut) });
}

async function handlePublish(request, env, user){
  const b = await bodyJson(request);
  const title = String(b.title||"").trim().slice(0,120), caption = String(b.caption||"").trim().slice(0,1000);
  const bibleRef = String(b.bible_ref||"").trim().slice(0,80);
  const effect = EFFECTS.indexOf(b.effect) >= 0 ? b.effect : "";
  const visibility = ["public","followers","private"].includes(b.visibility) ? b.visibility : "public";
  const location = String(b.location||"").trim().slice(0,60);
  const allowComment = b.allow_comment===false ? 0 : 1;
  const filter = String(b.filter||"").trim().slice(0,30);
  let tags = Array.isArray(b.tags) ? b.tags : String(b.tags||"").split(/[,，#\s]+/);
  tags = [...new Set(tags.map(t=>String(t).trim().replace(/^#/,"").slice(0,24)).filter(Boolean))].slice(0,8);
  if(!title && !caption) return err("写个标题或文案吧");
  let mediaKey = null, coverKey = null, mediaType = "video", mediaMime = null, externalUrl = null, needComplete = false;
  if(b.media_key){
    // 合并 complete：分片传完直接发布，省掉单独 complete 往返
    const f = await env.DB.prepare(
      "SELECT f.*, (SELECT COUNT(*) FROM media_chunks c WHERE c.media_key=f.media_key) AS got_parts," +
      " (SELECT COALESCE(SUM(size),0) FROM media_chunks c WHERE c.media_key=f.media_key) AS got_size" +
      " FROM media_files f WHERE f.media_key=? AND f.user_id=? AND f.status IN ('done','uploading')")
      .bind(String(b.media_key), user.id).first();
    if(!f) return err("视频还没上传完");
    if(f.status !== "done"){
      if(f.got_parts !== f.parts || f.got_size !== f.total_size) return err("分片还没传完（"+f.got_parts+"/"+f.parts+"），请重试");
      needComplete = true;
    }
    mediaKey = f.media_key; mediaMime = f.mime;
    mediaType = f.mime && f.mime.startsWith("image/") ? "image" : "video";
  } else if(b.external_url){
    const u = String(b.external_url).trim();
    if(!/^https:\/\/[^\s]+$/.test(u)) return err("外链必须是 https 直链（只接你有权的合法公开片源）");
    externalUrl = u.slice(0,1000);
  } else return err("先上传视频/图片，或填合法公开片源直链");
  if(b.cover_key){
    const cf = await env.DB.prepare(
      "SELECT f.*, (SELECT COUNT(*) FROM media_chunks c WHERE c.media_key=f.media_key) AS got_parts," +
      " (SELECT COALESCE(SUM(size),0) FROM media_chunks c WHERE c.media_key=f.media_key) AS got_size" +
      " FROM media_files f WHERE f.media_key=? AND f.user_id=? AND f.status IN ('done','uploading')")
      .bind(String(b.cover_key), user.id).first();
    if(cf && (cf.status === "done" || (cf.got_parts === cf.parts && cf.got_size === cf.total_size))) coverKey = cf.media_key;
  }
  const createdAt = now();
  const stmts = [];
  if(needComplete) stmts.push(env.DB.prepare("UPDATE media_files SET status='done' WHERE media_key=?").bind(mediaKey));
  if(coverKey) stmts.push(env.DB.prepare("UPDATE media_files SET status='done' WHERE media_key=?").bind(coverKey));
  stmts.push(env.DB.prepare(
    "INSERT INTO xingshi_videos (user_id,title,caption,tags,bible_ref,effect,media_key,cover_key,media_type,media_mime,external_url,created_at,visibility,location,allow_comment,filter) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(user.id, title, caption, tags.join(","), bibleRef, effect, mediaKey, coverKey, mediaType, mediaMime, externalUrl, createdAt, visibility, location, allowComment, filter));
  stmts.push(env.DB.prepare("UPDATE users SET xp=xp+20 WHERE id=?").bind(user.id));
  let results;
  if(env.DB.batch) results = await env.DB.batch(stmts);
  else { results = []; for(const q of stmts) results.push(await q.run()); }
  const insertRes = results[(needComplete?1:0) + (coverKey?1:0)];
  // 直接组装返回，不再回查一遍（发布后立即返回）
  return json({ ok:true, video: videoOut({
    id: insertRes.meta.last_row_id, title, caption, tags: tags.join(","), bible_ref: bibleRef, effect,
    media_key: mediaKey, cover_key: coverKey, media_type: mediaType, external_url: externalUrl, visibility, location, allow_comment:allowComment, filter, views:0, shares:0, created_at: createdAt,
    like_count:0, comment_count:0, favorite_count:0, liked:0, favorited:0, following_author:0,
    author_id: user.id, author_name: user.name, author_no: user.xingyu_no, author_style: user.name_style,
    author_xp: (user.xp||0)+20, author_avatar: user.avatar_key }) });
}

async function toggle(env, table, videoId, userId){
  const v = await env.DB.prepare("SELECT id,user_id,title FROM xingshi_videos WHERE id=?").bind(videoId).first();
  if(!v) return err("视频不存在", 404);
  const exist = await env.DB.prepare("SELECT 1 AS x FROM "+table+" WHERE video_id=? AND user_id=?").bind(videoId, userId).first();
  if(exist) await env.DB.prepare("DELETE FROM "+table+" WHERE video_id=? AND user_id=?").bind(videoId, userId).run();
  else await env.DB.prepare("INSERT INTO "+table+" (video_id,user_id,created_at) VALUES (?,?,?)").bind(videoId, userId, now()).run();
  const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM "+table+" WHERE video_id=?").bind(videoId).first();
  if(!exist) await notify(env, v.user_id, userId, table==="xingshi_likes"?"like":"favorite", videoId, v.title||"");
  return json({ ok:true, active:!exist, count:c.n });
}

async function handleComments(env, videoId){
  const rows = await env.DB.prepare(
    "SELECT c.*, u.name AS author_name, u.name_style AS author_style, u.xp AS author_xp, u.avatar_key AS author_avatar" +
    " FROM xingshi_comments c JOIN users u ON u.id=c.user_id WHERE c.video_id=? ORDER BY c.id ASC LIMIT 200").bind(videoId).all();
  return json({ ok:true, comments:(rows.results||[]).map(c=>({ id:c.id, content:c.content, created_at:c.created_at,
    author:{ id:c.user_id, name:c.author_name, name_style:c.author_style||"rainbow", level:levelOf(c.author_xp||0),
      avatar_url:c.author_avatar?"/media/"+c.author_avatar:null } })) });
}
async function handleAddComment(request, env, user, videoId){
  const b = await bodyJson(request);
  const content = String(b.content||"").trim().slice(0,500);
  if(!content) return err("评论不能为空");
  const v = await env.DB.prepare("SELECT id,user_id,allow_comment FROM xingshi_videos WHERE id=?").bind(videoId).first();
  if(!v) return err("视频不存在", 404);
  if(v.allow_comment===0 && v.user_id!==user.id) return err("作者已关闭评论");
  const res = await env.DB.prepare("INSERT INTO xingshi_comments (video_id,user_id,content,created_at) VALUES (?,?,?,?)")
    .bind(videoId, user.id, content, now()).run();
  await env.DB.prepare("UPDATE users SET xp=xp+2 WHERE id=?").bind(user.id).run();
  await notify(env, v.user_id, user.id, "comment", videoId, content);
  return json({ ok:true, id:res.meta.last_row_id });
}
async function handleFollow(env, user, followeeId){
  if(followeeId === user.id) return err("不能关注自己");
  const target = await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(followeeId).first();
  if(!target) return err("用户不存在", 404);
  const exist = await env.DB.prepare("SELECT 1 AS x FROM xingshi_follows WHERE follower_id=? AND followee_id=?").bind(user.id, followeeId).first();
  if(exist) await env.DB.prepare("DELETE FROM xingshi_follows WHERE follower_id=? AND followee_id=?").bind(user.id, followeeId).run();
  else await env.DB.prepare("INSERT INTO xingshi_follows (follower_id,followee_id,created_at) VALUES (?,?,?)").bind(user.id, followeeId, now()).run();
  const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM xingshi_follows WHERE followee_id=?").bind(followeeId).first();
  if(!exist) await notify(env, followeeId, user.id, "follow", null, "");
  return json({ ok:true, following:!exist, followers:c.n });
}
async function handleProfile(env, viewer, userId){
  const u = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(userId).first();
  if(!u) return err("用户不存在", 404);
  const uid = viewer ? viewer.id : 0;
  const stats = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM xingshi_follows WHERE followee_id=?) AS followers," +
    " (SELECT COUNT(*) FROM xingshi_follows WHERE follower_id=?) AS following," +
    " (SELECT COUNT(*) FROM xingshi_likes l JOIN xingshi_videos v ON v.id=l.video_id WHERE v.user_id=?) AS likes_received").bind(userId, userId, userId).first();
  const isSelf = viewer && viewer.id===userId;
  const rows = await env.DB.prepare(VIDEO_SELECT + " WHERE v.user_id=? AND (COALESCE(v.visibility,'public')='public' OR ?="+ "1) ORDER BY v.id DESC LIMIT 60").bind(uid, uid, uid, userId, isSelf?1:0).all();
  const privateRows = isSelf ? await env.DB.prepare(VIDEO_SELECT + " WHERE v.user_id=? AND v.visibility='private' ORDER BY v.id DESC LIMIT 60").bind(uid,uid,uid,userId).all() : {results:[]};
  const following = viewer ? !!(await env.DB.prepare("SELECT 1 AS x FROM xingshi_follows WHERE follower_id=? AND followee_id=?").bind(viewer.id, userId).first()) : false;
  const prof = await env.DB.prepare("SELECT city,cover_key FROM xingshi_profiles WHERE user_id=?").bind(userId).first();
  const likedRows = await env.DB.prepare(VIDEO_SELECT + " WHERE v.id IN (SELECT video_id FROM xingshi_likes WHERE user_id=?) ORDER BY v.id DESC LIMIT 60").bind(uid, uid, uid, userId).all();
  const favRows = await env.DB.prepare(VIDEO_SELECT + " WHERE v.id IN (SELECT video_id FROM xingshi_favorites WHERE user_id=?) ORDER BY v.id DESC LIMIT 60").bind(uid, uid, uid, userId).all();
  const userOut = publicUser(u); userOut.city = prof ? (prof.city||"") : "";
  userOut.cover_url = prof && prof.cover_key ? "/media/"+prof.cover_key : null;
  const settings = await getSettings(env,userId);
  const hideLikes = !isSelf && settings.likes_private==="1";
  return json({ ok:true, user:userOut, stats, following, videos:(rows.results||[]).map(videoOut),
    private_videos:(privateRows.results||[]).map(videoOut),
    liked_videos:hideLikes?[]:(likedRows.results||[]).map(videoOut), favorite_videos:hideLikes?[]:(favRows.results||[]).map(videoOut), likes_private:hideLikes });
}
async function handleSearchUsers(env, q){
  if(!q) return json({ ok:true, users:[] });
  const like = "%"+q+"%";
  const rows = await env.DB.prepare("SELECT * FROM users WHERE name LIKE ? OR xingyu_no LIKE ? LIMIT 30").bind(like, like).all();
  return json({ ok:true, users:(rows.results||[]).map(publicUser) });
}

async function handleSaveProfile(request, env, user){
  const b = await bodyJson(request);
  const city = String(b.city==null?"":b.city).trim().slice(0,30), bio = String(b.bio==null ? (user.bio||"") : b.bio).trim().slice(0,200);
  const name = String(b.name==null?(user.name||""):b.name).trim().slice(0,30);
  if(!name) return err("昵称不能为空");
  const cur = await env.DB.prepare("SELECT city,cover_key FROM xingshi_profiles WHERE user_id=?").bind(user.id).first();
  const finalCity = b.city==null ? (cur?cur.city||"":"") : city;
  let coverKey = cur ? cur.cover_key : null;
  if(b.cover_key){
    const cf = await env.DB.prepare("SELECT media_key,status,(SELECT COUNT(*) FROM media_chunks c WHERE c.media_key=media_files.media_key) AS got,parts FROM media_files WHERE media_key=? AND user_id=?").bind(String(b.cover_key),user.id).first();
    if(cf && (cf.status==="done"||cf.got===cf.parts)){ coverKey=cf.media_key; await env.DB.prepare("UPDATE media_files SET status='done' WHERE media_key=?").bind(coverKey).run(); }
  }
  await env.DB.prepare("INSERT INTO xingshi_profiles (user_id,city,cover_key,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET city=excluded.city, cover_key=excluded.cover_key, updated_at=excluded.updated_at")
    .bind(user.id, finalCity, coverKey, now()).run();
  let avatarKey = user.avatar_key;
  if(b.avatar_key){
    const af = await env.DB.prepare("SELECT media_key,status,(SELECT COUNT(*) FROM media_chunks c WHERE c.media_key=media_files.media_key) AS got,parts FROM media_files WHERE media_key=? AND user_id=?").bind(String(b.avatar_key),user.id).first();
    if(af && (af.status==="done"||af.got===af.parts)){ avatarKey=af.media_key; await env.DB.prepare("UPDATE media_files SET status='done' WHERE media_key=?").bind(avatarKey).run(); }
  }
  await env.DB.prepare("UPDATE users SET bio=?,name=?,avatar_key=? WHERE id=?").bind(bio,name,avatarKey,user.id).run();
  const fresh = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(user.id).first();
  const me=meUser(fresh); me.city=finalCity; me.cover_url=coverKey?"/media/"+coverKey:null;
  return json({ ok:true, city:finalCity, bio, user:me });
}
async function handleNotifications(env, user){
  const rows = await env.DB.prepare(
    "SELECT n.*, u.name AS from_name, u.name_style AS from_style, u.avatar_key AS from_avatar FROM xingshi_notifications n JOIN users u ON u.id=n.from_user_id WHERE n.user_id=? ORDER BY n.id DESC LIMIT 100")
    .bind(user.id).all();
  const unread = (rows.results||[]).filter(r=>!r.is_read).length;
  return json({ ok:true, unread, notifications:(rows.results||[]).map(r=>({ id:r.id, type:r.type, video_id:r.video_id,
    text:r.text||"", is_read:!!r.is_read, created_at:r.created_at,
    from:{ id:r.from_user_id, name:r.from_name, name_style:r.from_style||"rainbow",
      avatar_url:r.from_avatar?"/media/"+r.from_avatar:null } })) });
}
async function handleFriends(env, user){
  const rows = await env.DB.prepare(
    "SELECT u.*, EXISTS(SELECT 1 FROM xingshi_follows f2 WHERE f2.follower_id=u.id AND f2.followee_id=?) AS follows_me" +
    " FROM xingshi_follows f JOIN users u ON u.id=f.followee_id WHERE f.follower_id=? ORDER BY u.id DESC LIMIT 100")
    .bind(user.id, user.id).all();
  const vids = await env.DB.prepare(VIDEO_SELECT + " WHERE v.user_id IN (SELECT followee_id FROM xingshi_follows WHERE follower_id=?) ORDER BY v.id DESC LIMIT 30")
    .bind(user.id, user.id, user.id, user.id).all();
  return json({ ok:true, friends:(rows.results||[]).map(u=>{ const o=publicUser(u); o.mutual=!!u.follows_me; return o; }),
    videos:(vids.results||[]).map(videoOut) });
}
async function handleLiveList(env){
  const rows = await env.DB.prepare(
    "SELECT r.*, u.name AS host_name, u.name_style AS host_style, u.avatar_key AS host_avatar FROM xingshi_live_rooms r JOIN users u ON u.id=r.host_id WHERE r.status='live' ORDER BY r.id DESC LIMIT 50").all();
  return json({ ok:true, rooms:(rows.results||[]).map(r=>({ id:r.id, title:r.title, views:r.views||0, created_at:r.created_at,
    host:{ id:r.host_id, name:r.host_name, name_style:r.host_style||"rainbow", avatar_url:r.host_avatar?"/media/"+r.host_avatar:null } })) });
}
async function handleLiveCreate(request, env, user){
  const b = await bodyJson(request);
  const title = String(b.title||"").trim().slice(0,80) || "福音直播间";
  const res = await env.DB.prepare("INSERT INTO xingshi_live_rooms (host_id,title,created_at) VALUES (?,?,?)").bind(user.id, title, now()).run();
  return json({ ok:true, room:{ id:res.meta.last_row_id, title } });
}
async function handleLiveMessages(env, roomId){
  const room = await env.DB.prepare("SELECT r.*, u.name AS host_name FROM xingshi_live_rooms r JOIN users u ON u.id=r.host_id WHERE r.id=?").bind(roomId).first();
  if(!room) return err("直播间不存在", 404);
  const rows = await env.DB.prepare(
    "SELECT m.*, u.name AS author_name, u.name_style AS author_style FROM xingshi_live_messages m JOIN users u ON u.id=m.user_id WHERE m.room_id=? ORDER BY m.id DESC LIMIT 100").bind(roomId).all();
  return json({ ok:true, room:{ id:room.id, title:room.title, status:room.status, host_id:room.host_id, host_name:room.host_name, views:room.views||0 },
    messages:(rows.results||[]).reverse().map(m=>({ id:m.id, content:m.content, created_at:m.created_at,
      author:{ id:m.user_id, name:m.author_name, name_style:m.author_style||"rainbow" } })) });
}


// 公开片源播放代理：走星视自有域名转发，国内国外都能点开播放（只放行合法公开源域名）
async function handleProxyVideo(request, url){
  const src = url.searchParams.get("src")||"";
  let target;
  try{ target = new URL(src); }catch(e){ return err("播放地址不对"); }
  const okHost = /(^|\.)archive\.org$/.test(target.hostname) || target.hostname==="upload.wikimedia.org";
  if(target.protocol!=="https:" || !okHost) return err("只代理合法公开片源（Archive.org / Wikimedia Commons）",403);
  const headers = { "user-agent":"Xingshi/3.2 (szxfuyin.com)" };
  const range = request.headers.get("range");
  if(range) headers["range"] = range;
  const upstream = await fetch(target.toString(), { headers, redirect:"follow" });
  const out = new Headers();
  for(const h of ["content-type","content-length","content-range","accept-ranges","last-modified","etag"]){
    const v = upstream.headers.get(h); if(v) out.set(h,v);
  }
  if(!out.get("content-type")) out.set("content-type","video/mp4");
  out.set("cache-control","public, max-age=86400");
  out.set("access-control-allow-origin","*");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export default {
  async fetch(request, env, ctx){
    const url = new URL(request.url), path = url.pathname;
    try{
      if(path === "/" || path === "/index.html")
        return new Response(HTML, { headers:{ "content-type":"text/html; charset=utf-8", "cache-control":"no-store" } });
      if(!env.DB) return err("服务器还没绑 D1 数据库", 500);
      await ensureSchema(env);
      if(path === "/api/health")
        return json({ ok:true, app:"星视", version:"3.2.0", features:["foryou","following","city","live","friends","messages","share-platforms","cover","oauth-login","email-login","phone-login","password-recovery","change-password","settings","edit-profile","private-works","dm","search-topics","publish-trim","report-block","public-feed","archive-org","wikimedia-commons","auto-refresh"], db:true, media:"d1-chunks", effects:EFFECTS, time:now() });
      if(path.startsWith("/media/")) return handleMedia(request, env, decodeURIComponent(path.slice(7)));
      if(path === "/api/proxy/video" && request.method === "GET") return handleProxyVideo(request, url);
      if(path === "/oauth-setup") return oauthSetupPage(request, env);
      if(path === "/api/auth/oauth/providers") return json({ ok:true, providers:Object.keys(OAUTH_PROVIDERS).map(k=>({ key:k, label:OAUTH_PROVIDERS[k].label, icon:OAUTH_PROVIDERS[k].icon, enabled:!!oauthCreds(env,k) })) });
      { const om = /^\/api\/auth\/oauth\/([a-z]+)(\/callback)?$/.exec(path);
        if(om && om[2]) return oauthCallback(request, env, om[1]);
        if(om) return oauthStart(request, env, om[1]); }
      if(path === "/api/register" && request.method === "POST") return handleRegister(request, env);
      if(path === "/api/login" && request.method === "POST") return handleLogin(request, env);
      if(path === "/api/auth/config" && request.method === "GET")
        return json({ ok:true, email_login:true, phone_login:true,
          email_code_enabled: mailConfigured(env), sms_code_enabled: smsConfigured(env),
          recovery_code:true,
          note:"邮件需配 RESEND_API_KEY+MAIL_FROM，短信需配 TWILIO_* 或 SMS_WEBHOOK_URL；未配置时用注册恢复码找回" });
      if((path === "/api/auth/forgot" || path === "/api/forgot") && request.method === "POST") return handleForgot(request, env);
      if((path === "/api/auth/reset" || path === "/api/reset") && request.method === "POST") return handleReset(request, env);
      const user = await authUser(request, env);
      if(path === "/api/feed" && request.method === "GET") return handleFeed(env, user, url.searchParams, ctx);
      if(path === "/api/feed/refresh" && request.method === "POST"){ const r = await syncPublicVideos(env, true); return json({ ok:true, ...r, note:"合法公开片源已更新：Archive.org/NASA/Wikimedia Commons" }); }
      if(path === "/api/feed/categories" && request.method === "GET"){
        const rows = await env.DB.prepare("SELECT category, COUNT(*) AS n FROM xingshi_videos WHERE category<>'' AND COALESCE(visibility,'public')='public' GROUP BY category ORDER BY n DESC").all();
        return json({ ok:true, categories:(rows.results||[]) }); }
      if(path === "/api/users/search" && request.method === "GET") return handleSearchUsers(env, (url.searchParams.get("q")||"").trim());
      let m;
      if((m = /^\/api\/users\/(\d+)$/.exec(path)) && request.method === "GET") return handleProfile(env, user, parseInt(m[1],10));
      if((m = /^\/api\/videos\/(\d+)\/comments$/.exec(path)) && request.method === "GET") return handleComments(env, parseInt(m[1],10));
      if(path === "/api/live" && request.method === "GET") return handleLiveList(env);
      if((m = /^\/api\/live\/(\d+)\/messages$/.exec(path)) && request.method === "GET") return handleLiveMessages(env, parseInt(m[1],10));
      if(!user) return err("请先登录（与星聊同账号）", 401);
      if(path === "/api/me" && request.method === "GET"){
        const prof = await env.DB.prepare("SELECT city FROM xingshi_profiles WHERE user_id=?").bind(user.id).first();
        const me = meUser(user); me.city = prof ? (prof.city||"") : "";
        const un = await env.DB.prepare("SELECT COUNT(*) AS n FROM xingshi_notifications WHERE user_id=? AND is_read=0").bind(user.id).first();
        me.unread = un ? un.n : 0;
        return json({ ok:true, user:me });
      }
      if(path === "/api/profile" && request.method === "POST") return handleSaveProfile(request, env, user);
      if((path === "/api/auth/change-password" || path === "/api/change-password") && request.method === "POST") return handleChangePassword(request, env, user);
      if(path === "/api/auth/recovery-code" && request.method === "POST"){
        const code = await setRecovery(env, user.id);
        return json({ ok:true, recovery_code:code, recovery_hint:"请保存恢复码，只显示这一次，旧恢复码已作废" });
      }
      if(path === "/api/auth/bind" && request.method === "POST"){
        const b = await bodyJson(request);
        if(b.phone){
          const phone = validPhone(b.phone);
          if(!phone) return err("手机号格式不对");
          const dup = await env.DB.prepare("SELECT id FROM users WHERE phone=? AND id<>?").bind(phone, user.id).first();
          if(dup) return err("这个手机号已绑别的账号");
          await env.DB.prepare("UPDATE users SET phone=? WHERE id=?").bind(phone, user.id).run();
        }
        if(b.email){
          const email = String(b.email).trim().toLowerCase();
          if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("邮箱格式不对");
          const dup = await env.DB.prepare("SELECT id FROM users WHERE email=? AND id<>?").bind(email, user.id).first();
          if(dup) return err("这个邮箱已绑别的账号");
          await env.DB.prepare("UPDATE users SET email=? WHERE id=?").bind(email, user.id).run();
        }
        const fresh = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(user.id).first();
        return json({ ok:true, user: meUser(fresh) });
      }
      if(path === "/api/settings" && request.method === "GET") return json({ok:true,settings:await getSettings(env,user.id)});
      if(path === "/api/settings" && request.method === "POST"){
        const b=await bodyJson(request); const allowed=["private_account","likes_private","show_online","allow_dm","allow_comment","notify_like","notify_comment","notify_follow","autoplay","data_saver","language","theme"];
        for(const k of allowed){ if(b[k]!=null) await env.DB.prepare("INSERT INTO xingshi_settings(user_id,key,value) VALUES(?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value").bind(user.id,k,String(b[k]).slice(0,20)).run(); }
        return json({ok:true,settings:await getSettings(env,user.id)});
      }
      if(path === "/api/search" && request.method === "GET"){
        const q=(url.searchParams.get("q")||"").trim(); const like="%"+q+"%";
        const users=q?await env.DB.prepare("SELECT * FROM users WHERE name LIKE ? OR xingyu_no LIKE ? LIMIT 30").bind(like,like).all():{results:[]};
        const topics=q?await env.DB.prepare("SELECT tags FROM xingshi_videos WHERE tags LIKE ? AND COALESCE(visibility,'public')='public' LIMIT 100").bind(like).all():{results:[]};
        const tmap={}; (topics.results||[]).forEach(r=>(r.tags||"").split(",").filter(Boolean).forEach(t=>{ if(t.includes(q)) tmap[t]=(tmap[t]||0)+1; }));
        return json({ok:true,users:(users.results||[]).map(publicUser),topics:Object.keys(tmap).map(t=>({tag:t,count:tmap[t]}))});
      }
      if(path === "/api/dm" && request.method === "GET"){
        const rows=await env.DB.prepare("SELECT d.*,u.name AS other_name,u.name_style AS other_style,u.avatar_key AS other_avatar,u.xingyu_no AS other_no FROM xingshi_dms d JOIN users u ON u.id=CASE WHEN d.from_id=? THEN d.to_id ELSE d.from_id END WHERE d.from_id=? OR d.to_id=? ORDER BY d.id DESC LIMIT 200").bind(user.id,user.id,user.id).all();
        const seen={},threads=[];
        for(const r of (rows.results||[])){ const oid=r.from_id===user.id?r.to_id:r.from_id; if(seen[oid]) continue; seen[oid]=1;
          threads.push({user:{id:oid,name:r.other_name,name_style:r.other_style||"rainbow",xingyu_no:r.other_no,avatar_url:r.other_avatar?"/media/"+r.other_avatar:null},last:r.content,created_at:r.created_at,unread:(r.to_id===user.id&&!r.is_read)?1:0}); }
        return json({ok:true,threads});
      }
      if((m=/^\/api\/dm\/(\d+)$/.exec(path)) && request.method==="GET"){
        const oid=parseInt(m[1],10);
        await env.DB.prepare("UPDATE xingshi_dms SET is_read=1 WHERE from_id=? AND to_id=?").bind(oid,user.id).run();
        const rows=await env.DB.prepare("SELECT * FROM xingshi_dms WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?) ORDER BY id ASC LIMIT 200").bind(user.id,oid,oid,user.id).all();
        const other=await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(oid).first();
        return json({ok:true,other:publicUser(other),messages:(rows.results||[]).map(r=>({id:r.id,from_id:r.from_id,content:r.content,created_at:r.created_at}))});
      }
      if((m=/^\/api\/dm\/(\d+)$/.exec(path)) && request.method==="POST"){
        const oid=parseInt(m[1],10),b=await bodyJson(request),content=String(b.content||"").trim().slice(0,1000);
        if(!content) return err("消息不能为空"); if(oid===user.id) return err("不能私信自己");
        const other=await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(oid).first(); if(!other) return err("用户不存在",404);
        const st=await getSettings(env,oid); if(st.allow_dm==="0") return err("对方已关闭私信");
        const blocked=await env.DB.prepare("SELECT 1 AS x FROM xingshi_blocks WHERE blocker_id=? AND blocked_id=?").bind(oid,user.id).first(); if(blocked) return err("对方已拉黑你");
        const res=await env.DB.prepare("INSERT INTO xingshi_dms(from_id,to_id,content,created_at) VALUES(?,?,?,?)").bind(user.id,oid,content,now()).run();
        await notify(env,oid,user.id,"dm",null,content.slice(0,80));
        return json({ok:true,id:res.meta.last_row_id});
      }
      if((m=/^\/api\/videos\/(\d+)\/visibility$/.exec(path)) && request.method==="POST"){
        const b=await bodyJson(request),vis=["public","followers","private"].includes(b.visibility)?b.visibility:"public";
        const r=await env.DB.prepare("UPDATE xingshi_videos SET visibility=? WHERE id=? AND user_id=?").bind(vis,parseInt(m[1],10),user.id).run();
        if(!r.meta||!r.meta.changes) return err("只能改自己的作品",404); return json({ok:true,visibility:vis});
      }
      if((m=/^\/api\/videos\/(\d+)\/report$/.exec(path)) && request.method==="POST"){
        const b=await bodyJson(request); await env.DB.prepare("INSERT INTO xingshi_reports(reporter_id,video_id,reason,created_at) VALUES(?,?,?,?)").bind(user.id,parseInt(m[1],10),String(b.reason||"举报").slice(0,200),now()).run(); return json({ok:true});
      }
      if((m=/^\/api\/users\/(\d+)\/block$/.exec(path)) && request.method==="POST"){
        const oid=parseInt(m[1],10); const ex=await env.DB.prepare("SELECT 1 AS x FROM xingshi_blocks WHERE blocker_id=? AND blocked_id=?").bind(user.id,oid).first();
        if(ex) await env.DB.prepare("DELETE FROM xingshi_blocks WHERE blocker_id=? AND blocked_id=?").bind(user.id,oid).run();
        else await env.DB.prepare("INSERT INTO xingshi_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)").bind(user.id,oid,now()).run();
        return json({ok:true,blocked:!ex});
      }
      if((m=/^\/api\/comments\/(\d+)$/.exec(path)) && request.method==="DELETE"){
        const r=await env.DB.prepare("DELETE FROM xingshi_comments WHERE id=? AND user_id=?").bind(parseInt(m[1],10),user.id).run();
        if(!r.meta||!r.meta.changes) return err("只能删自己的评论",404); return json({ok:true});
      }
      if((m=/^\/api\/users\/(\d+)\/(followers|following)$/.exec(path)) && request.method==="GET"){
        const oid=parseInt(m[1],10),kind=m[2];
        const q=kind==="followers"?"SELECT u.* FROM xingshi_follows f JOIN users u ON u.id=f.follower_id WHERE f.followee_id=? LIMIT 100":"SELECT u.* FROM xingshi_follows f JOIN users u ON u.id=f.followee_id WHERE f.follower_id=? LIMIT 100";
        const rows=await env.DB.prepare(q).bind(oid).all(); return json({ok:true,users:(rows.results||[]).map(publicUser)});
      }
      if(path === "/api/notifications" && request.method === "GET") return handleNotifications(env, user);
      if(path === "/api/notifications/read" && request.method === "POST"){
        await env.DB.prepare("UPDATE xingshi_notifications SET is_read=1 WHERE user_id=?").bind(user.id).run();
        return json({ ok:true });
      }
      if(path === "/api/friends" && request.method === "GET") return handleFriends(env, user);
      if(path === "/api/live" && request.method === "GET") return handleLiveList(env);
      if(path === "/api/live" && request.method === "POST") return handleLiveCreate(request, env, user);
      if((m = /^\/api\/live\/(\d+)\/messages$/.exec(path)) && request.method === "GET") return handleLiveMessages(env, parseInt(m[1],10));
      if((m = /^\/api\/live\/(\d+)\/messages$/.exec(path)) && request.method === "POST"){
        const roomId = parseInt(m[1],10), b = await bodyJson(request);
        const content = String(b.content||"").trim().slice(0,300);
        if(!content) return err("说点什么吧");
        const room = await env.DB.prepare("SELECT id,status FROM xingshi_live_rooms WHERE id=?").bind(roomId).first();
        if(!room || room.status !== "live") return err("直播已结束", 404);
        await env.DB.prepare("INSERT INTO xingshi_live_messages (room_id,user_id,content,created_at) VALUES (?,?,?,?)").bind(roomId, user.id, content, now()).run();
        return handleLiveMessages(env, roomId);
      }
      if((m = /^\/api\/live\/(\d+)\/join$/.exec(path)) && request.method === "POST"){
        await env.DB.prepare("UPDATE xingshi_live_rooms SET views=views+1 WHERE id=?").bind(parseInt(m[1],10)).run();
        return handleLiveMessages(env, parseInt(m[1],10));
      }
      if((m = /^\/api\/live\/(\d+)\/end$/.exec(path)) && request.method === "POST"){
        const r = await env.DB.prepare("UPDATE xingshi_live_rooms SET status='ended', ended_at=? WHERE id=? AND host_id=?").bind(now(), parseInt(m[1],10), user.id).run();
        if(!r.meta || !r.meta.changes) return err("只能结束自己的直播", 404);
        return json({ ok:true });
      }
      if(path === "/api/upload/init" && request.method === "POST") return handleUploadInit(request, env, user);
      if((m = /^\/api\/upload\/([^/]+)\/part\/(\d+)$/.exec(path)) && request.method === "PUT")
        return handleUploadPart(request, env, user, decodeURIComponent(m[1]), parseInt(m[2],10));
      if((m = /^\/api\/upload\/([^/]+)\/complete$/.exec(path)) && request.method === "POST")
        return handleUploadComplete(env, user, decodeURIComponent(m[1]));
      if(path === "/api/videos" && request.method === "POST") return handlePublish(request, env, user);
      if((m = /^\/api\/videos\/(\d+)\/like$/.exec(path)) && request.method === "POST") return toggle(env, "xingshi_likes", parseInt(m[1],10), user.id);
      if((m = /^\/api\/videos\/(\d+)\/favorite$/.exec(path)) && request.method === "POST") return toggle(env, "xingshi_favorites", parseInt(m[1],10), user.id);
      if((m = /^\/api\/videos\/(\d+)\/comments$/.exec(path)) && request.method === "POST") return handleAddComment(request, env, user, parseInt(m[1],10));
      if((m = /^\/api\/videos\/(\d+)\/share$/.exec(path)) && request.method === "POST"){
        await env.DB.prepare("UPDATE xingshi_videos SET shares=shares+1 WHERE id=?").bind(parseInt(m[1],10)).run();
        const v = await env.DB.prepare("SELECT shares FROM xingshi_videos WHERE id=?").bind(parseInt(m[1],10)).first();
        if(!v) return err("视频不存在", 404);
        return json({ ok:true, shares:v.shares });
      }
      if((m = /^\/api\/videos\/(\d+)\/view$/.exec(path)) && request.method === "POST"){
        await env.DB.prepare("UPDATE xingshi_videos SET views=views+1 WHERE id=?").bind(parseInt(m[1],10)).run();
        return json({ ok:true });
      }
      if((m = /^\/api\/videos\/(\d+)$/.exec(path)) && request.method === "DELETE"){
        const id = parseInt(m[1],10);
        const v = await env.DB.prepare("SELECT * FROM xingshi_videos WHERE id=? AND user_id=?").bind(id, user.id).first();
        if(!v) return err("只能删自己的视频", 404);
        await env.DB.prepare("DELETE FROM xingshi_likes WHERE video_id=?").bind(id).run();
        await env.DB.prepare("DELETE FROM xingshi_favorites WHERE video_id=?").bind(id).run();
        await env.DB.prepare("DELETE FROM xingshi_comments WHERE video_id=?").bind(id).run();
        await env.DB.prepare("DELETE FROM xingshi_videos WHERE id=?").bind(id).run();
        if(v.media_key){
          await env.DB.prepare("DELETE FROM media_chunks WHERE media_key=?").bind(v.media_key).run();
          await env.DB.prepare("DELETE FROM media_files WHERE media_key=?").bind(v.media_key).run();
        }
        return json({ ok:true });
      }
      if((m = /^\/api\/users\/(\d+)\/follow$/.exec(path)) && request.method === "POST") return handleFollow(env, user, parseInt(m[1],10));
      return err("接口不存在", 404);
    }catch(e){
      return err("服务器出错：" + (e && e.message ? e.message : e), 500);
    }
  }
};

// ---- 前端单页（原创界面）：竖屏上下滑信息流 ----
const HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>星视 · 福音短视频</title>
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{background:#070b1d;color:#fff;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;overflow:hidden}
#feed{height:100dvh;overflow-y:auto;scroll-snap-type:y mandatory;scrollbar-width:none}
#feed::-webkit-scrollbar{display:none}
.slide{height:100dvh;scroll-snap-align:start;scroll-snap-stop:always;position:relative;display:flex;align-items:center;justify-content:center;background:radial-gradient(120% 90% at 50% 0%,#1b2560 0%,#070b1d 60%)}
.slide video,.slide img.main{width:100%;height:100%;object-fit:contain;background:#000}
.topbar{position:fixed;top:0;left:0;right:0;z-index:20;display:flex;align-items:center;gap:18px;padding:calc(12px + env(safe-area-inset-top)) 16px 10px;background:linear-gradient(rgba(0,0,0,.55),transparent)}
.logo{font-size:20px;font-weight:800;letter-spacing:2px}
.logo span{color:#ffd76a}
.tabs{display:flex;gap:18px;margin:0 auto}
.tab{font-size:17px;opacity:.65;padding-bottom:4px;cursor:pointer}
.tab.on{opacity:1;font-weight:700;border-bottom:3px solid #ffd76a}
.iconbtn{font-size:22px;cursor:pointer;background:none;border:none;color:#fff}
.rail{position:absolute;right:10px;bottom:110px;z-index:10;display:flex;flex-direction:column;align-items:center;gap:18px}
.rail button{background:none;border:none;color:#fff;font-size:30px;cursor:pointer;text-shadow:0 2px 8px rgba(0,0,0,.6)}
.rail .cnt{font-size:12px;text-align:center;margin-top:-14px;text-shadow:0 1px 4px #000}
.rail .liked{color:#ff4d6d}.rail .faved{color:#ffd76a}
.avatar{width:52px;height:52px;border-radius:50%;border:2px solid #ffd76a;background:linear-gradient(135deg,#3b4bd8,#8a4bd8);display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;overflow:hidden;cursor:pointer}
.avatar img{width:100%;height:100%;object-fit:cover}
.followplus{margin-top:-14px;width:20px;height:20px;border-radius:50%;background:#ff4d6d;color:#fff;border:none;font-size:15px;line-height:1;cursor:pointer;z-index:2}
.meta{position:absolute;left:14px;right:86px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:10;text-shadow:0 1px 6px rgba(0,0,0,.8)}
.meta .author{font-size:17px;font-weight:700;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.lv{background:linear-gradient(90deg,#b8860b,#ffd76a);color:#3a2a00;font-size:11px;font-weight:800;border-radius:8px;padding:2px 7px}
.medal{font-size:11px;border:1px solid #ffd76a;color:#ffd76a;border-radius:8px;padding:1px 6px}
.meta .title{font-size:16px;margin-top:8px;line-height:1.45}
.meta .cap{font-size:14px;opacity:.92;margin-top:4px;line-height:1.45}
.meta .bible{margin-top:8px;display:inline-block;background:rgba(255,215,106,.16);border:1px solid rgba(255,215,106,.6);color:#ffe9a8;border-radius:10px;padding:4px 10px;font-size:13px}
.meta .tags{margin-top:8px;font-size:14px;color:#9fd8ff}
.meta .tags span{margin-right:10px;cursor:pointer}
.effect{position:absolute;top:calc(64px + env(safe-area-inset-top));left:14px;z-index:9;background:rgba(20,26,70,.55);border:1px solid rgba(255,215,106,.55);color:#ffe9a8;border-radius:999px;padding:5px 12px;font-size:13px;animation:glow 2.2s ease-in-out infinite}
@keyframes glow{0%,100%{box-shadow:0 0 6px rgba(255,215,106,.25)}50%{box-shadow:0 0 18px rgba(255,215,106,.75)}}
.name-rainbow{background:linear-gradient(90deg,#ff6b6b,#ffd76a,#6bffb8,#6bb8ff,#c86bff);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 3s linear infinite}
.name-gold{background:linear-gradient(90deg,#b8860b,#ffe9a8,#b8860b);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 3s linear infinite}
.name-ice{background:linear-gradient(90deg,#6bb8ff,#d8f4ff,#6bb8ff);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:flow 3s linear infinite}
@keyframes flow{to{background-position:200% 0}}
.bottombar{position:fixed;left:0;right:0;bottom:0;z-index:20;display:flex;justify-content:space-around;align-items:center;padding:8px 0 calc(8px + env(safe-area-inset-bottom));background:rgba(5,8,24,.88);border-top:1px solid rgba(255,255,255,.12)}
.bottombar button{background:none;border:none;color:#fff;font-size:14px;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:2px}
.bottombar .plus{width:52px;height:36px;border-radius:12px;background:linear-gradient(90deg,#ff4d6d,#ffd76a);color:#20103a;font-size:24px;font-weight:900;justify-content:center}
.empty{height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center;padding:24px}
.empty h2{font-size:24px}.empty p{opacity:.75;line-height:1.7;max-width:340px}
.bigbtn{background:linear-gradient(90deg,#ff4d6d,#ffd76a);color:#20103a;border:none;border-radius:999px;padding:13px 34px;font-size:17px;font-weight:800;cursor:pointer}
.sheet{position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.6);display:none}
.sheet.open{display:block}
.panel{position:absolute;left:0;right:0;bottom:0;max-height:86dvh;overflow-y:auto;background:#111736;border-radius:22px 22px 0 0;padding:20px 18px calc(20px + env(safe-area-inset-bottom))}
.panel h3{font-size:19px;margin-bottom:14px}
.panel input[type=text],.panel input[type=email],.panel input[type=password],.panel textarea,.panel select{width:100%;background:#1b2350;border:1px solid rgba(255,255,255,.18);color:#fff;border-radius:12px;padding:12px 14px;font-size:16px;margin-bottom:12px}
.panel textarea{min-height:76px;resize:vertical}
.panel label{font-size:13px;opacity:.75;display:block;margin-bottom:6px}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}
.chip{border:1px solid rgba(255,215,106,.55);color:#ffe9a8;border-radius:999px;padding:6px 13px;font-size:14px;cursor:pointer;background:transparent}
.chip.on{background:#ffd76a;color:#3a2a00;font-weight:700}
.progress{height:10px;background:#1b2350;border-radius:6px;overflow:hidden;margin-bottom:12px;display:none}
.progress i{display:block;height:100%;width:0;background:linear-gradient(90deg,#ff4d6d,#ffd76a)}
.comment{display:flex;gap:10px;padding:11px 0;border-bottom:1px solid rgba(255,255,255,.08)}
.comment .avatar{width:38px;height:38px;font-size:16px;flex:none}
.comment .who{font-size:13px;opacity:.85}.comment .txt{font-size:15px;margin-top:2px;line-height:1.5;word-break:break-all}
.row{display:flex;gap:10px}.row input{flex:1}
.sendbtn{background:#ffd76a;color:#3a2a00;border:none;border-radius:12px;padding:0 20px;font-weight:800;font-size:16px;cursor:pointer}
.ghostbtn{background:none;border:1px solid rgba(255,255,255,.35);color:#fff;border-radius:999px;padding:10px 22px;font-size:15px;cursor:pointer}
#toast{position:fixed;left:50%;bottom:110px;transform:translateX(-50%);z-index:60;background:rgba(10,14,40,.94);border:1px solid rgba(255,215,106,.6);color:#fff;border-radius:999px;padding:10px 20px;font-size:15px;display:none;max-width:88vw;text-align:center}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:3px;margin-top:14px}
.grid .cell{aspect-ratio:3/4;background:#1b2350;position:relative;overflow:hidden;cursor:pointer}
.grid .cell video,.grid .cell img{width:100%;height:100%;object-fit:cover}
.grid .cell span{position:absolute;left:6px;bottom:6px;font-size:12px;text-shadow:0 1px 4px #000}
.profilehead{text-align:center;padding:6px 0 4px}
.profilehead .avatar{width:84px;height:84px;font-size:36px;margin:0 auto}
.stats{display:flex;justify-content:center;gap:34px;margin:14px 0;font-size:14px}
.stats b{display:block;font-size:19px}
.hint{font-size:13px;opacity:.65;line-height:1.7;margin-bottom:12px}
.bottombar button{flex:1;position:relative}
.bottombar button.on{color:#ffd76a;font-weight:700}
.badge{position:absolute;top:-4px;right:calc(50% - 22px);background:#ff4d6d;color:#fff;font-size:11px;min-width:18px;height:18px;border-radius:9px;line-height:18px;padding:0 4px;display:none}
.livebtn{background:rgba(255,77,109,.9);color:#fff;border:none;border-radius:999px;padding:6px 12px;font-size:14px;font-weight:700;cursor:pointer;flex:none}
.page{position:fixed;inset:0;bottom:calc(58px + env(safe-area-inset-bottom));z-index:30;background:#070b1d;overflow-y:auto;display:none;padding:calc(16px + env(safe-area-inset-top)) 16px 24px}
.page.open{display:block}
.page h2{font-size:22px;margin-bottom:14px}
.ptabs{display:flex;gap:26px;justify-content:center;margin:16px 0 4px;border-bottom:1px solid rgba(255,255,255,.12)}
.ptab{font-size:16px;opacity:.65;padding-bottom:9px;cursor:pointer}
.ptab.on{opacity:1;font-weight:700;border-bottom:3px solid #ffd76a}
.sharegrid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;text-align:center;margin:8px 0 6px}
.sharegrid button{background:#1b2350;border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:16px;padding:16px 4px;font-size:13px;cursor:pointer}
.sharegrid button span{display:block;font-size:26px;margin-bottom:6px}
.disc{width:46px;height:46px;border-radius:50%;background:conic-gradient(#ffd76a,#3b4bd8,#ff4d6d,#ffd76a);border:3px solid #111;animation:spin 5s linear infinite;cursor:pointer}
@keyframes spin{to{transform:rotate(360deg)}}
.liveroom{display:flex;gap:12px;align-items:center;background:#111736;border:1px solid rgba(255,215,106,.35);border-radius:16px;padding:14px;margin-bottom:12px;cursor:pointer}
.livetag{background:#ff4d6d;color:#fff;font-size:11px;font-weight:800;border-radius:6px;padding:2px 7px}
.msgitem{display:flex;gap:11px;padding:13px 2px;border-bottom:1px solid rgba(255,255,255,.08);align-items:center}
.msgitem .dot{width:9px;height:9px;border-radius:50%;background:#ff4d6d;flex:none}
.friendrow{display:flex;gap:11px;align-items:center;padding:11px 2px;border-bottom:1px solid rgba(255,255,255,.08)}
.closeX{float:right;background:none;border:none;color:#fff;font-size:22px;cursor:pointer}
.pubbtns{display:flex;gap:10px;margin-bottom:12px}
.setrow{display:flex;align-items:center;gap:12px;width:100%;text-align:left;background:#141b45;border:1px solid rgba(255,255,255,.1);color:#fff;border-radius:14px;padding:15px;margin-bottom:9px;font-size:16px;cursor:pointer}
.setrow span{flex:1}.setrow small{display:block;opacity:.65;font-size:13px;margin-top:3px}
.switch{width:50px;height:28px;border-radius:14px;background:#39406e;position:relative;flex:none}
.switch i{position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:.2s}
.switch.on{background:#ffd76a}.switch.on i{left:25px;background:#3a2a00}
.coverbg{height:130px;border-radius:18px;background:linear-gradient(135deg,#27337d,#8a4bd8,#ff4d6d);background-size:cover;background-position:center;margin:-6px -4px 0}
.profilehead .avatar{margin-top:-42px;border:4px solid #111736}
input[type=range]{width:100%;accent-color:#ffd76a}
.dmme{text-align:right}.dmme .txt{display:inline-block;background:#ffd76a;color:#20103a;border-radius:14px;padding:8px 12px}
.dmother .txt{display:inline-block;background:#232b5e;border-radius:14px;padding:8px 12px}
.pubbtns button{flex:1;background:#1b2350;border:1px solid rgba(255,215,106,.5);color:#ffe9a8;border-radius:14px;padding:14px 4px;font-size:16px;font-weight:700;cursor:pointer}
/* 大字清晰版 v3.1：手机字号图标全面放大 */
body{font-size:19px;line-height:1.55}
.topbar{gap:14px;padding:calc(16px + env(safe-area-inset-top)) 18px 14px}
.livebtn{font-size:19px;padding:10px 18px}
.tabs{gap:26px}.tab{font-size:23px;padding-bottom:6px}
.iconbtn{font-size:34px;min-width:48px;min-height:48px}
.bottombar{padding:12px 0 calc(12px + env(safe-area-inset-bottom))}
.bottombar button{font-size:19px;gap:4px;min-height:60px}
.bottombar .plus{width:76px;height:50px;font-size:34px;border-radius:16px}
.badge{font-size:14px;min-width:24px;height:24px;line-height:24px;border-radius:12px}
.rail{right:14px;bottom:140px;gap:24px}
.rail button{font-size:42px}.rail .cnt{font-size:17px;margin-top:-18px}
.avatar{width:68px;height:68px;font-size:30px}
.followplus{width:28px;height:28px;font-size:22px;margin-top:-18px}
.meta{left:18px;right:104px;bottom:calc(112px + env(safe-area-inset-bottom))}
.meta .author{font-size:24px}.meta .title{font-size:22px;line-height:1.5}
.meta .cap{font-size:20px}.meta .bible{font-size:18px;padding:7px 14px}
.meta .tags{font-size:19px}.lv,.medal{font-size:15px;padding:3px 10px}
.effect{font-size:18px;padding:8px 16px;top:calc(86px + env(safe-area-inset-top))}
.disc{width:60px;height:60px}
.empty h2{font-size:32px}.empty p{font-size:20px;max-width:420px}
.bigbtn{font-size:23px;padding:17px 44px}
.panel{padding:26px 22px calc(26px + env(safe-area-inset-bottom))}
.panel h3{font-size:26px}.page h2{font-size:30px}
.panel input[type=text],.panel input[type=email],.panel input[type=password],.panel textarea,.panel select{font-size:21px;padding:17px 18px;border-radius:16px}
.panel label{font-size:18px}.hint{font-size:17px}
.chip{font-size:19px;padding:10px 18px}
.sendbtn{font-size:21px;padding:0 28px}.ghostbtn{font-size:20px;padding:14px 30px}
.comment .avatar{width:52px;height:52px;font-size:22px}
.comment .who{font-size:18px}.comment .txt{font-size:21px}
#toast{font-size:20px;padding:14px 26px;bottom:140px}
.grid .cell span{font-size:17px}
.profilehead .avatar{width:112px;height:112px;font-size:48px}
.stats{font-size:19px;gap:44px}.stats b{font-size:27px}
.ptab{font-size:22px}.ptabs{gap:34px}
.sharegrid button{font-size:18px;padding:20px 4px}.sharegrid button span{font-size:36px}
.livetag{font-size:15px}.closeX{font-size:32px;min-width:48px;min-height:48px}
.setrow{font-size:22px;padding:20px}.setrow small{font-size:17px}
.pubbtns button{font-size:22px;padding:19px 4px}
.page{bottom:calc(84px + env(safe-area-inset-bottom));padding:calc(20px + env(safe-area-inset-top)) 18px 30px}
.switch{width:64px;height:36px;border-radius:18px}.switch i{width:30px;height:30px}.switch.on i{left:31px}
@media(max-width:380px){.tab{font-size:21px}.tabs{gap:18px}.livebtn{font-size:17px;padding:8px 13px}.bottombar button{font-size:17px}}

.empty{background:radial-gradient(90% 60% at 50% 32%,#2a3578 0%,#141b45 45%,#070b1d 100%);gap:20px}
.empty h2{letter-spacing:2px;text-shadow:0 0 24px rgba(255,215,106,.45)}
.empty p{opacity:.9}
.slide{background:radial-gradient(120% 90% at 50% 0%,#232e6e 0%,#070b1d 62%)}
button{transition:transform .12s ease,opacity .12s ease}button:active{transform:scale(.96)}
.panel{box-shadow:0 -12px 44px rgba(0,0,0,.55)}
.setrow,.liveroom{box-shadow:0 4px 18px rgba(0,0,0,.28)}
#feed{-webkit-overflow-scrolling:touch;overscroll-behavior:contain}
img,video{image-rendering:auto}
</style></head><body>
<div class="topbar">
  <button class="livebtn" id="liveBtn">📺 直播</button>
  <div class="tabs"><div class="tab" id="tabFollowing">关注</div><div class="tab on" id="tabForYou">推荐</div><div class="tab" id="tabCity">同城</div></div>
  <button class="iconbtn" id="searchBtn" aria-label="搜索">⌕</button>
</div>
<div id="feed"></div>
<div class="bottombar">
  <button id="homeBtn" class="on"><span style="font-size:30px">⌂</span>首页</button>
  <button id="friendsBtn"><span style="font-size:30px">👥</span>朋友</button>
  <button class="plus" id="publishBtn" aria-label="发布">＋</button>
  <button id="messagesBtn"><span style="font-size:30px">💬</span>消息<span class="badge" id="msgBadge"></span></button>
  <button id="meBtn"><span style="font-size:30px">☺</span>我</button>
</div>
<div class="page" id="friendsPage"><h2>朋友</h2><div id="friendsBody"><p class="hint">加载中…</p></div></div>
<div class="page" id="messagesPage"><h2>消息</h2><div id="messagesBody"><p class="hint">加载中…</p></div></div>

<div class="sheet" id="authSheet"><div class="panel">
  <h3 id="authTitle">登录星视</h3>
  <p class="hint">与星聊同一个账号：邮箱或手机号都能注册登录；星聊注册过的邮箱直接登录。</p>
  <div style="display:flex;gap:8px;margin-bottom:14px">
    <button class="ghostbtn" id="authTypeEmail" style="flex:1">📧 邮箱登录</button>
    <button class="ghostbtn" id="authTypePhone" style="flex:1">📱 手机号登录</button>
  </div>
  <div id="authMain">
  <div id="nameRow" style="display:none"><label>昵称</label><input type="text" id="authName" placeholder="你的昵称"></div>
  <label id="authAccountLabel">邮箱</label><input type="email" id="authEmail" placeholder="邮箱" autocomplete="username">
  <div id="bindRow" style="display:none"><label id="bindLabel">绑定手机号（可选，绑了两种都能登录）</label><input type="tel" id="authBind" placeholder="可选"></div>
  <label>密码</label><input type="password" id="authPass" placeholder="至少 6 位" autocomplete="current-password">
  <p class="hint" id="authSmsNote" style="display:none">📱 手机号注册不用短信验证码：短信验证码服务还没开通（发短信要付费短信服务），现在手机号＋密码直接注册；注册成功会给恢复码，忘记密码用恢复码重置。短信开通后注册/找回会加验证码。</p>
  <button class="bigbtn" id="authGo" style="width:100%">登录</button>
  <p style="display:flex;justify-content:space-between;margin-top:14px">
    <button class="ghostbtn" id="authSwitch">没有账号？去注册</button>
    <button class="ghostbtn" id="authForgot">忘记密码？</button>
  </p>
  </div>
  <div id="forgotBox" style="display:none">
    <p class="hint" id="forgotHint">填注册邮箱或手机号找回密码。</p>
    <label>邮箱或手机号</label><input type="text" id="forgotAccount" placeholder="邮箱或手机号">
    <button class="ghostbtn" id="forgotSend" style="width:100%;margin-bottom:12px">发送验证码 / 找回</button>
    <label>验证码或注册恢复码</label><input type="text" id="forgotCode" placeholder="6 位验证码，或 XY-XXXX-XXXX-XXXX 恢复码">
    <label>新密码</label><input type="password" id="forgotPass" placeholder="至少 6 位">
    <button class="bigbtn" id="forgotReset" style="width:100%">重置密码</button>
    <p style="text-align:center;margin-top:14px"><button class="ghostbtn" id="forgotBack">返回登录</button></p>
  </div>
  <div id="recoveryBox" style="display:none;background:rgba(255,215,106,.12);border:1px solid rgba(255,215,106,.6);border-radius:14px;padding:14px;margin-top:14px">
    <p style="font-weight:700;color:#ffd76a">🔑 你的恢复码（只显示这一次，请保存好）</p>
    <p id="recoveryCode" style="font-size:20px;letter-spacing:1px;text-align:center;margin:10px 0;word-break:break-all"></p>
    <p class="hint">忘记密码时用恢复码重置。邮件/短信验证码开通后也能用验证码找回。</p>
    <button class="bigbtn" id="recoveryDone" style="width:100%">我已保存，继续</button>
  </div>
  <p class="hint" style="text-align:center;margin-top:16px">— 各大平台账号登录 —</p>
  <div id="oauthBtns" style="display:grid;grid-template-columns:1fr 1fr;gap:8px"></div>
  <p class="hint" style="text-align:center"><a href="/oauth-setup" style="color:#ffd76a">平台开通说明</a>（待开通的点开看申请方法，不假登录）</p>
</div></div>

<div class="sheet" id="publishSheet"><div class="panel">
  <h3>发布到星视</h3>
  <div class="pubbtns"><button id="captureBtn">📷 拍摄</button><button id="uploadBtn">⬆ 上传</button></div>
  <label>拍摄或上传视频/图片（选好就自动开始上传，填标题时后台传；图片自动压缩，视频并行加速，单文件 ≤200MB）</label>
  <input type="file" id="pubFile" accept="video/mp4,video/webm,video/quicktime,image/jpeg,image/png,image/webp,image/gif" style="margin-bottom:12px">
  <input type="file" id="pubCapture" accept="video/*,image/*" capture="environment" style="display:none">
  <label>封面图（可选，选好自动上传）</label>
  <input type="file" id="pubCover" accept="image/jpeg,image/png,image/webp" style="margin-bottom:12px">
  <div class="progress" id="pubProgress"><i></i></div><p class="hint" id="pubProgressText" style="display:none"></p>
  <label>或填你有权的合法公开片源 https 直链（不接盗版）</label>
  <input type="text" id="pubExternal" placeholder="https://…/video.mp4">
  <label>标题</label><input type="text" id="pubTitle" placeholder="比如：创世纪第一章 · 神说要有光">
  <label>文案</label><textarea id="pubCaption" placeholder="分享这段视频的感动…"></textarea>
  <label>话题标签（空格分隔）</label><input type="text" id="pubTags" placeholder="福音 圣经 敬拜">
  <label>圣经经文出处（可选）</label><input type="text" id="pubBible" placeholder="比如：创世纪 1:3">
  <label>天使特效（每款不重复，选一个）</label>
  <div class="chips" id="effectChips"></div>
  <label>剪辑预览（选视频后可调开始/结束、倍速、滤镜；发布保存设置）</label>
  <video id="pubPreview" controls playsinline style="width:100%;max-height:300px;background:#000;border-radius:14px;display:none"></video>
  <div id="trimBox" style="display:none"><label>开始秒 <span id="trimStartVal">0</span></label><input type="range" id="trimStart" min="0" max="60" step="0.5" value="0">
  <label>结束秒 <span id="trimEndVal">0</span></label><input type="range" id="trimEnd" min="0" max="60" step="0.5" value="0">
  <label>倍速</label><select id="pubSpeed"><option value="0.5">0.5x 慢放</option><option value="1" selected>1x 原速</option><option value="1.5">1.5x</option><option value="2">2x 快放</option></select>
  <label>滤镜</label><div class="chips" id="filterChips"><button class="chip on" data-filter="">原图</button><button class="chip" data-filter="warm">暖阳</button><button class="chip" data-filter="gold">金光</button><button class="chip" data-filter="ice">清透</button><button class="chip" data-filter="mono">黑白</button></div></div>
  <label>位置</label><div class="row"><input type="text" id="pubLocation" placeholder="比如：河南·濮阳"><button class="sendbtn" id="pubLocate">定位</button></div>
  <label>谁可以看</label><select id="pubVisibility"><option value="public">公开 · 所有人可见</option><option value="followers">关注我的人可见</option><option value="private">私密 · 仅自己可见</option></select>
  <label><input type="checkbox" id="pubAllowComment" checked> 允许评论</label>
  <div class="row" style="margin:12px 0"><button class="ghostbtn" id="pubDraft" style="flex:1">存草稿</button><button class="ghostbtn" id="pubDraftLoad" style="flex:1">打开草稿</button></div>
  <button class="bigbtn" id="pubGo" style="width:100%">发布</button>
</div></div>

<div class="sheet" id="commentSheet"><div class="panel">
  <h3><span id="commentTitle">评论</span><button class="closeX" onclick="closeSheet('commentSheet')">✕</button></h3><div id="commentList"></div>
  <div class="chips" id="commentEmoji"><button class="chip">🙏</button><button class="chip">❤️</button><button class="chip">✨</button><button class="chip">👏</button><button class="chip">😊</button><button class="chip">🔥</button></div>
  <div class="row" style="margin-top:14px"><input type="text" id="commentInput" placeholder="说点什么…"><button class="sendbtn" id="commentSend">发送</button></div>
</div></div>

<div class="sheet" id="searchSheet"><div class="panel">
  <h3>搜索</h3>
  <div class="row"><input type="text" id="searchInput" placeholder="搜视频、话题、作者、星语号"><button class="sendbtn" id="searchGo">搜索</button></div>
  <div class="ptabs"><div class="ptab on" data-stab="all">综合</div><div class="ptab" data-stab="users">用户</div><div class="ptab" data-stab="topics">话题</div><div class="ptab" data-stab="videos">视频</div></div>
  <div id="searchUsers" style="margin-top:12px"></div><div id="searchTopics"></div>
  <p class="hint">热门话题</p><div class="chips"><button class="chip" data-tag="福音">#福音</button><button class="chip" data-tag="圣经">#圣经</button><button class="chip" data-tag="敬拜">#敬拜</button><button class="chip" data-tag="祷告">#祷告</button></div>
</div></div>

<div class="sheet" id="shareSheet"><div class="panel">
  <h3>分享<button class="closeX" onclick="closeSheet('shareSheet')">✕</button></h3>
  <div class="sharegrid" id="shareGrid">
    <button data-platform="wechat"><span>💬</span>微信</button>
    <button data-platform="douyin"><span>🎵</span>抖音</button>
    <button data-platform="kuaishou"><span>⚡</span>快手</button>
    <button data-platform="xiaohongshu"><span>📕</span>小红书</button>
    <button data-platform="xigua"><span>🍉</span>西瓜视频</button>
    <button data-platform="weibo"><span>👁</span>微博</button>
    <button data-platform="bilibili"><span>📺</span>B站</button>
    <button data-platform="youtube"><span>▶️</span>YouTube</button>
    <button data-platform="tiktok"><span>🎶</span>TikTok</button>
    <button data-platform="x"><span>𝕏</span>X</button>
    <button data-platform="facebook"><span>f</span>Facebook</button>
    <button data-platform="instagram"><span>📷</span>Instagram</button>
    <button data-platform="qq"><span>🐧</span>QQ</button>
    <button data-platform="whatsapp"><span>📞</span>WhatsApp</button>
    <button data-platform="telegram"><span>✈️</span>Telegram</button>
    <button id="shareCopy"><span>🔗</span>复制链接</button>
    <button id="shareSystem"><span>↗</span>系统分享</button>
    <button id="shareFriends"><span>👥</span>星视朋友</button>
  </div><p class="hint" id="shareHint"></p>
  <p class="hint">微信/抖音/快手/小红书/西瓜视频/B站/Instagram 没有网页一键分享：点它们会自动复制链接并打开对应平台，粘贴发送即可。微博/X/Facebook/QQ/WhatsApp/Telegram 直接打开分享页。</p>
</div></div>
<div class="sheet" id="liveSheet"><div class="panel" id="livePanel"></div></div>
<div class="sheet" id="profileSheet"><div class="panel" id="profilePanel"></div></div>
<div class="sheet" id="settingsSheet"><div class="panel" id="settingsPanel"></div></div>
<div class="sheet" id="editSheet"><div class="panel" id="editPanel"></div></div>
<div class="sheet" id="dmSheet"><div class="panel" id="dmPanel"></div></div>
<div class="sheet" id="listSheet"><div class="panel" id="listPanel"></div></div>
<div id="toast"></div>

<script>
var EFFECTS = ["天使之翼","白鸽橄榄","伯利恒之星","圣灵火焰","彩虹之约","挪亚方舟","生命河","金色号角","橄榄枝环","新耶路撒冷","晨星之光","恩典雨露"];
var store = {
  get: function(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } },
  set: function(k,v){ try{ localStorage.setItem(k,v); }catch(e){} },
  del: function(k){ try{ localStorage.removeItem(k); }catch(e){} }
};
var state = { token: store.get("xingshi_token")||"", me: null, tab:"foryou", videos:[], commentVideoId:null, effect:"" };
function $(id){ return document.getElementById(id); }
function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
var toastTimer = null;
function toast(msg){ var t=$("toast"); t.textContent=msg; t.style.display="block"; clearTimeout(toastTimer); toastTimer=setTimeout(function(){ t.style.display="none"; }, 2600); }
function api(path, opts){
  opts = opts || {};
  var headers = { "content-type":"application/json" };
  if(state.token) headers["authorization"] = "Bearer " + state.token;
  return fetch(path, { method: opts.method||"GET", headers: headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined }).then(function(r){
    return r.json().then(function(d){ if(!r.ok || d.ok===false) throw new Error(d.error||"请求失败"); return d; });
  });
}
function nameClass(style){ return style==="gold" ? "name-gold" : style==="ice" ? "name-ice" : "name-rainbow"; }
function avatarHtml(author){
  if(author.avatar_url) return '<div class="avatar" data-profile="'+author.id+'"><img src="'+esc(author.avatar_url)+'" alt=""></div>';
  return '<div class="avatar" data-profile="'+author.id+'">'+esc((author.name||"星").slice(0,1))+'</div>';
}
function slideHtml(v){
  var media = v.media_type==="image"
    ? '<img class="main" src="'+esc(v.media_url)+'" alt="">'
    : '<video src="'+esc(v.media_url)+'" '+(v.cover_url?'poster="'+esc(v.cover_url)+'" ':"")+'loop playsinline preload="metadata"></video>';
  var medals = (v.author.medals||[]).map(function(m){ return '<span class="medal">'+esc(m)+'</span>'; }).join("");
  var tags = (v.tags||[]).map(function(t){ return '<span data-tag="'+esc(t)+'">#'+esc(t)+'</span>'; }).join("");
  var followBtn = (state.me && state.me.id===v.author.id) ? "" :
    '<button class="followplus" data-follow="'+v.author.id+'" title="关注">'+(v.following_author?"✓":"＋")+'</button>';
  return '<section class="slide" data-vid="'+v.id+'">' + media +
    (v.effect ? '<div class="effect">✦ '+esc(v.effect)+'</div>' : "") +
    '<div class="rail">' + avatarHtml(v.author) + followBtn +
      '<button data-like="'+v.id+'" class="'+(v.liked?"liked":"")+'">♥</button><div class="cnt" id="likeCnt'+v.id+'">'+v.like_count+'</div>' +
      '<button data-comment="'+v.id+'">💬</button><div class="cnt">'+v.comment_count+'</div>' +
      '<button data-fav="'+v.id+'" class="'+(v.favorited?"faved":"")+'">★</button><div class="cnt" id="favCnt'+v.id+'">'+v.favorite_count+'</div>' +
      '<button data-share="'+v.id+'">↗</button><div class="cnt" id="shareCnt'+v.id+'">'+v.shares+'</div>' +
      '<div class="disc" data-profile="'+v.author.id+'" title="作者主页"></div>' +
    '</div>' +
    '<div class="meta"><div class="author"><span class="'+nameClass(v.author.name_style)+'">@'+esc(v.author.name)+'</span>' +
      '<span class="lv">LV'+v.author.level+'</span>' + medals + '</div>' +
      (v.title ? '<div class="title">'+esc(v.title)+'</div>' : "") +
      (v.caption ? '<div class="cap">'+esc(v.caption)+'</div>' : "") +
      ((v.location||v.author.city) ? '<div class="cap">📍 '+esc(v.location||v.author.city)+'</div>' : "") +
      (v.bible_ref ? '<div class="bible">📖 '+esc(v.bible_ref)+'</div>' : "") +
      (v.source_name ? '<div class="cap">🌐 '+esc(v.category||"公开片源")+' · 来源 '+esc(v.source_name)+'</div>' : "") +
      (tags ? '<div class="tags">'+tags+'</div>' : "") +
    '</div></section>';
}
var observer = null;
function renderFeed(){
  var feed = $("feed");
  if(!state.videos.length){
    feed.innerHTML = '<div class="empty"><h2>星视 · 福音短视频</h2>' +
      '<p>'+(state.tab==="following" ? "你关注的人还没发视频。去推荐里关注作者，或自己发第一条。" : "公开片源正在自动更新，稍等刷新；也可以发第一条福音短视频。")+'</p>' +
      '<button class="bigbtn" onclick="openPublish()">＋ 发布第一条</button></div>';
    return;
  }
  feed.innerHTML = state.videos.map(slideHtml).join("");
  if(observer) observer.disconnect();
  observer = new IntersectionObserver(function(entries){
    entries.forEach(function(en){
      var vid = en.target.querySelector("video");
      if(en.isIntersecting){
        if(vid){ vid.muted = false; vid.play().catch(function(){ vid.muted = true; vid.play().catch(function(){}); }); }
        var id = en.target.getAttribute("data-vid");
        if(state.token && id) api("/api/videos/"+id+"/view", { method:"POST", body:{} }).catch(function(){});
      } else if(vid){ vid.pause(); }
    });
  }, { threshold: 0.65 });
  feed.querySelectorAll(".slide").forEach(function(s){
    observer.observe(s);
    var vid = s.querySelector("video");
    if(vid) vid.addEventListener("click", function(){ if(vid.paused) vid.play(); else vid.pause(); });
  });
}
function loadFeed(query){
  var path = "/api/feed?tab=" + state.tab + "&limit=20" + (query||"");
  return api(path).then(function(d){ state.videos = d.videos; renderFeed(); $("feed").scrollTop = 0; })
    .catch(function(e){ toast(e.message); if(/登录/.test(e.message)) openAuth();
    if(/城市/.test(e.message) && state.me) openProfile(state.me.id); });
}
function setTab(tab){
  state.tab = tab;
  $("tabForYou").className = "tab" + (tab==="foryou" ? " on" : "");
  $("tabFollowing").className = "tab" + (tab==="following" ? " on" : "");
  $("tabCity").className = "tab" + (tab==="city" ? " on" : "");
  closePages(); setNav("homeBtn");
  loadFeed();
}
function closePages(){ $("friendsPage").className="page"; $("messagesPage").className="page"; }
function setNav(id){
  ["homeBtn","friendsBtn","messagesBtn","meBtn"].forEach(function(b){ $(b).className = b===id ? "on" : ""; });
}
function updateBadge(n){
  var b = $("msgBadge");
  if(n > 0){ b.style.display="block"; b.textContent = n > 99 ? "99+" : n; } else b.style.display="none";
}
function requireLogin(){ if(state.token) return true; openAuth(); return false; }

// 登录 / 注册（邮箱 / 手机号切换）/ 找回密码
var authMode = "login", authType = "email";
function openAuth(){ $("authSheet").className = "sheet open"; }
function closeSheet(id){ $(id).className = "sheet"; }
function paintAuth(){
  $("authTitle").textContent = authMode==="login" ? "登录星视" : "注册星视（星聊同账号）";
  $("nameRow").style.display = authMode==="register" ? "block" : "none";
  $("bindRow").style.display = authMode==="register" ? "block" : "none";
  $("bindLabel").textContent = authType==="email" ? "绑定手机号（可选，绑了两种都能登录）" : "绑定邮箱（可选，绑了两种都能登录）";
  $("authBind").type = authType==="email" ? "tel" : "email";
  $("authBind").placeholder = authType==="email" ? "手机号（可选）" : "邮箱（可选）";
  $("authGo").textContent = authMode==="login" ? "登录" : "注册";
  $("authSwitch").textContent = authMode==="login" ? "没有账号？去注册" : "已有账号？去登录";
  $("authAccountLabel").textContent = authType==="email" ? "邮箱" : "手机号";
  $("authEmail").type = authType==="email" ? "email" : "tel";
  $("authEmail").placeholder = authType==="email" ? "邮箱" : "手机号（11 位）";
  $("authTypeEmail").style.background = authType==="email" ? "rgba(255,215,106,.35)" : "";
  $("authTypePhone").style.background = authType==="phone" ? "rgba(255,215,106,.35)" : "";
  $("authTypeEmail").textContent = authMode==="register" ? "📧 邮箱注册" : "📧 邮箱登录";
  $("authTypePhone").textContent = authMode==="register" ? "📱 手机号注册" : "📱 手机号登录";
  $("authSmsNote").style.display = authType==="phone" ? "block" : "none";
}
$("authSwitch").onclick = function(){ authMode = authMode==="login" ? "register" : "login"; paintAuth(); };
$("authTypeEmail").onclick = function(){ authType = "email"; paintAuth(); };
$("authTypePhone").onclick = function(){ authType = "phone"; paintAuth(); };
paintAuth();
fetch("/api/auth/config").then(function(r){ return r.json(); }).then(function(d){
  var parts = [];
  parts.push(d.email_code_enabled ? "邮箱验证码已开通" : "邮箱验证码未开通");
  parts.push(d.sms_code_enabled ? "短信验证码已开通" : "短信验证码未开通");
  $("forgotHint").textContent = "填注册邮箱或手机号找回密码。" + parts.join("，") + "；未开通的用注册时保存的恢复码重置。";
}).catch(function(){});
$("authForgot").onclick = function(){
  $("authMain").style.display = "none"; $("forgotBox").style.display = "block";
  $("authTitle").textContent = "找回密码";
  $("forgotAccount").value = $("authEmail").value.trim();
};
$("forgotBack").onclick = function(){
  $("forgotBox").style.display = "none"; $("authMain").style.display = "block"; paintAuth();
};
$("forgotSend").onclick = function(){
  api("/api/auth/forgot", { method:"POST", body:{ account: $("forgotAccount").value.trim() } })
    .then(function(d){ toast(d.message); }).catch(function(e){ toast(e.message); });
};
function showRecovery(code){
  if(!code) return false;
  $("recoveryCode").textContent = code;
  $("recoveryBox").style.display = "block";
  try{ if(navigator.clipboard) navigator.clipboard.writeText(code); }catch(e){}
  return true;
}
$("recoveryDone").onclick = function(){
  $("recoveryBox").style.display = "none"; closeSheet("authSheet"); loadFeed();
};
$("forgotReset").onclick = function(){
  api("/api/auth/reset", { method:"POST", body:{
    account: $("forgotAccount").value.trim(), code: $("forgotCode").value.trim(),
    new_password: $("forgotPass").value } }).then(function(d){
    toast(d.message || "密码已重置");
    $("forgotBox").style.display = "none"; $("authMain").style.display = "block";
    authMode = "login"; paintAuth();
    if(!showRecovery(d.recovery_code)) closeSheet("authSheet");
  }).catch(function(e){ toast(e.message); });
};
fetch("/api/auth/oauth/providers").then(function(r){return r.json();}).then(function(d){
  $("oauthBtns").innerHTML = (d.providers||[]).map(function(p){
    return '<a href="/api/auth/oauth/'+p.key+'" style="text-decoration:none;text-align:center;padding:11px 6px;border-radius:12px;background:rgba(255,215,106,.12);border:1px solid rgba(255,215,106,.45);color:#fff;font-size:14px">'+p.icon+' '+p.label+(p.enabled?' 登录':' · 待开通')+'</a>';
  }).join("");
}).catch(function(){});
if(location.hash.indexOf("#oauth_token=")===0){
  state.token = location.hash.slice(13); store.set("xingshi_token", state.token);
  history.replaceState(null,"",location.pathname);
} else if(location.hash.indexOf("#oauth_error=")===0){
  setTimeout(function(){ toast(decodeURIComponent(location.hash.slice(13))); }, 600);
  history.replaceState(null,"",location.pathname);
}
$("authGo").onclick = function(){
  var account = $("authEmail").value.trim();
  var body = { account: account, password: $("authPass").value };
  if(authType==="email") body.email = account; else body.phone = account;
  if(authMode==="register"){
    body.name = $("authName").value.trim();
    var bind = $("authBind").value.trim();
    if(bind){ if(authType==="email") body.phone = bind; else body.email = bind; }
  }
  api(authMode==="login" ? "/api/login" : "/api/register", { method:"POST", body:body }).then(function(d){
    state.token = d.token; state.me = d.user; store.set("xingshi_token", d.token); updateBadge(d.user.unread||0);
    toast("欢迎，" + d.user.name);
    if(authMode==="register" && showRecovery(d.recovery_code)){ loadFeed(); return; }
    closeSheet("authSheet"); loadFeed();
  }).catch(function(e){ toast(e.message); });
};

// 发布（分片上传带进度）
function openPublish(){ if(!requireLogin()) return; $("publishSheet").className = "sheet open"; }
window.openPublish = openPublish;
$("effectChips").innerHTML = EFFECTS.map(function(e){ return '<button class="chip" data-effect="'+e+'">✦ '+e+'</button>'; }).join("");
$("effectChips").addEventListener("click", function(ev){
  var b = ev.target.closest("[data-effect]"); if(!b) return;
  state.effect = state.effect===b.getAttribute("data-effect") ? "" : b.getAttribute("data-effect");
  $("effectChips").querySelectorAll(".chip").forEach(function(c){
    c.className = "chip" + (c.getAttribute("data-effect")===state.effect ? " on" : "");
  });
});
function fmtMB(n){ return (n/1048576).toFixed(1) + "MB"; }
function showProgress(doneBytes, totalBytes, startedAt, label){
  var bar = $("pubProgress"), txt = $("pubProgressText");
  bar.style.display = "block"; txt.style.display = "block";
  var pct = totalBytes ? Math.min(100, Math.round(doneBytes/totalBytes*100)) : 0;
  bar.querySelector("i").style.width = pct + "%";
  var secs = Math.max(0.1, (Date.now()-startedAt)/1000), speed = doneBytes/secs;
  var eta = speed > 0 && doneBytes < totalBytes ? Math.ceil((totalBytes-doneBytes)/speed) : 0;
  txt.textContent = (label||"上传中") + " " + pct + "% · " + fmtMB(doneBytes) + " / " + fmtMB(totalBytes) +
    (speed > 0 ? " · " + fmtMB(speed) + "/s" : "") + (eta ? " · 还剩约 " + eta + " 秒" : "");
  return pct;
}
function hideProgress(){ $("pubProgress").style.display = "none"; $("pubProgressText").style.display = "none"; }
// 图片预压缩：大图缩到 1080 宽内转 JPEG，通常小 5-10 倍，上传快很多
function compressImage(file){
  if(!/^image\\/(jpeg|png|webp)$/.test(file.type) || file.size < 700*1024 || !window.createImageBitmap)
    return Promise.resolve(file);
  return createImageBitmap(file).then(function(bmp){
    var scale = Math.min(1, 1080/bmp.width, 1920/bmp.height);
    var canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width*scale); canvas.height = Math.round(bmp.height*scale);
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return new Promise(function(resolve){
      canvas.toBlob(function(blob){
        if(blob && blob.size < file.size)
          resolve(new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type:"image/jpeg" }));
        else resolve(file);
      }, "image/jpeg", 0.82);
    });
  }).catch(function(){ return file; });
}
// 并行分片上传（4 路并发 + 真实字节进度 + 失败自动重试），旧版是 900KB 逐片串行
function uploadFile(file){
  var startedAt = Date.now();
  showProgress(0, file.size, startedAt, "准备上传");
  return api("/api/upload/init", { method:"POST", body:{ filename:file.name, mime:file.type, size:file.size } }).then(function(init){
    var loaded = new Array(init.parts).fill(0), next = 0, lastShown = 0;
    function report(){
      var t = Date.now(); if(t - lastShown < 200) return; lastShown = t;
      var sum = 0; for(var i=0;i<loaded.length;i++) sum += loaded[i];
      showProgress(Math.min(sum, file.size), file.size, startedAt, "上传中");
    }
    function sendPart(idx, attempt){
      return new Promise(function(resolve, reject){
        var blob = file.slice(idx*init.part_size, Math.min(file.size,(idx+1)*init.part_size));
        var xhr = new XMLHttpRequest();
        xhr.open("PUT", "/api/upload/"+encodeURIComponent(init.upload_id)+"/part/"+(idx+1));
        xhr.setRequestHeader("authorization", "Bearer " + state.token);
        xhr.upload.onprogress = function(e){ loaded[idx] = e.loaded; report(); };
        xhr.onload = function(){
          var d = null; try{ d = JSON.parse(xhr.responseText); }catch(e){}
          if(xhr.status >= 200 && xhr.status < 300 && d && d.ok !== false){
            loaded[idx] = blob.size; report(); resolve();
          } else reject(new Error((d && d.error) || "上传失败"));
        };
        xhr.onerror = function(){ reject(new Error("网络中断")); };
        xhr.send(blob);
      }).catch(function(e){
        if(attempt >= 3) throw e;
        loaded[idx] = 0;
        return new Promise(function(r){ setTimeout(r, 600*attempt); }).then(function(){ return sendPart(idx, attempt+1); });
      });
    }
    function worker(){
      if(next >= init.parts) return Promise.resolve();
      var idx = next++;
      return sendPart(idx, 1).then(worker);
    }
    var lanes = [];
    for(var i=0;i<Math.min(4, init.parts);i++) lanes.push(worker());
    return Promise.all(lanes).then(function(){
      showProgress(file.size, file.size, startedAt, "上传完成，发布中");
      return init.upload_id; // 发布接口合并校验分片，不再单独 complete
    });
  });
}
// 选好文件立刻后台预上传，填标题文案的时间不浪费；点发布时基本已传完
var preUpload = null, coverPre = null;
state.selectedFile = null;
function startPreUpload(file){
  state.selectedFile = file;
  preUpload = null; hideProgress();
  if(!file || !state.token) return;
  var rec = { file: file, mediaKey: null, error: null, promise: null };
  rec.promise = compressImage(file).then(function(f){
    if(f !== file) toast("图片已压缩 " + fmtMB(file.size) + " → " + fmtMB(f.size));
    return uploadFile(f);
  }).then(function(key){ rec.mediaKey = key; return key; })
    .catch(function(e){ rec.error = e; throw e; });
  rec.promise.catch(function(e){ toast("上传失败：" + e.message + "，点发布可重试"); });
  preUpload = rec;
}
$("pubFile").addEventListener("change", function(){ startPreUpload($("pubFile").files[0]); });
$("pubCapture").addEventListener("change", function(){ if($("pubCapture").files[0]){ startPreUpload($("pubCapture").files[0]); toast("拍摄完成，正在后台上传"); } });
$("captureBtn").onclick = function(){ $("pubCapture").click(); };
$("uploadBtn").onclick = function(){ $("pubFile").click(); };
$("pubCover").addEventListener("change", function(){
  var f = $("pubCover").files[0]; coverPre = null;
  if(!f || !state.token) return;
  coverPre = compressImage(f).then(uploadFile).then(function(k){ toast("封面已上传 ✓"); return k; });
  coverPre.catch(function(e){ toast("封面上传失败：" + e.message); coverPre = null; });
});
$("pubGo").onclick = function(){
  var file = state.selectedFile, external = $("pubExternal").value.trim();
  if(!file && !external){ toast("先选视频/图片，或填合法公开片源直链"); return; }
  $("pubGo").disabled = true;
  $("pubGo").textContent = file && !(preUpload && preUpload.mediaKey) ? "上传中…" : "发布中…";
  var prep;
  if(!file) prep = Promise.resolve(null);
  else if(preUpload && preUpload.file === file && !preUpload.error) prep = preUpload.promise;
  else prep = compressImage(file).then(uploadFile);
  prep.then(function(mediaKey){
    $("pubGo").textContent = "发布中…";
    return Promise.all([mediaKey, coverPre ? coverPre.catch(function(){ return null; }) : null]);
  }).then(function(keys){
    return api("/api/videos", { method:"POST", body:{
      title: $("pubTitle").value.trim(), caption: $("pubCaption").value.trim(),
      tags: $("pubTags").value.trim(), bible_ref: $("pubBible").value.trim(),
      effect: state.effect, media_key: keys[0], cover_key: keys[1], external_url: external || null,
      visibility: $("pubVisibility").value, location: $("pubLocation").value.trim(),
      allow_comment: $("pubAllowComment").checked, filter: state.pubFilter||"" } });
  }).then(function(d){
    closeSheet("publishSheet"); toast("发布成功 ✦");
    // 立即把新视频插到推荐流顶部，不再重新拉一遍信息流
    state.tab = "foryou";
    $("tabForYou").className = "tab on"; $("tabFollowing").className = "tab"; $("tabCity").className = "tab";
    if(d.video) state.videos.unshift(d.video);
    renderFeed(); $("feed").scrollTop = 0;
    $("pubFile").value = ""; $("pubCover").value=""; state.selectedFile=null; preUpload = null; coverPre=null; hideProgress(); closePages(); setNav("homeBtn");
  }).catch(function(e){ toast(e.message); }).then(function(){
    $("pubGo").disabled = false; $("pubGo").textContent = "发布";
  });
};

// 评论
function openComments(videoId){
  state.commentVideoId = videoId;
  $("commentSheet").className = "sheet open";
  $("commentList").innerHTML = '<p class="hint">加载中…</p>';
  api("/api/videos/"+videoId+"/comments").then(function(d){
    $("commentTitle").textContent = d.comments.length + " 条评论";
    $("commentList").innerHTML = d.comments.length ? d.comments.map(function(c){
      return '<div class="comment">' + avatarHtml(c.author) + '<div><div class="who"><span class="'+
        nameClass(c.author.name_style)+'">'+esc(c.author.name)+'</span> · LV'+c.author.level+'</div>' +
        '<div class="txt">'+esc(c.content)+'</div></div></div>';
    }).join("") : '<p class="hint">还没有评论，来说第一句。</p>';
  }).catch(function(e){ toast(e.message); });
}
$("commentSend").onclick = function(){
  if(!requireLogin()) return;
  var text = $("commentInput").value.trim(); if(!text) return;
  api("/api/videos/"+state.commentVideoId+"/comments", { method:"POST", body:{ content:text } })
    .then(function(){ $("commentInput").value=""; openComments(state.commentVideoId); })
    .catch(function(e){ toast(e.message); });
};

// 主页
function openProfile(userId){ state.profileUserId=userId;
  $("profileSheet").className = "sheet open";
  $("profilePanel").innerHTML = '<p class="hint">加载中…</p>';
  api("/api/users/"+userId).then(function(d){
    var u = d.user, isMe = state.me && state.me.id===u.id;
    function cellsOf(list){
      return list.map(function(v){
        var thumb = v.cover_url ? '<img src="'+esc(v.cover_url)+'" alt="">'
          : v.media_type==="image" ? '<img src="'+esc(v.media_url)+'" alt="">'
          : '<video src="'+esc(v.media_url)+'" preload="metadata" muted playsinline></video>';
        return '<div class="cell" data-open-video="'+v.id+'">'+thumb+'<span>♥ '+v.like_count+'</span>'+
        (isMe?'<button data-vis="'+v.id+'" data-cur="'+(v.visibility||"public")+'" style="position:absolute;top:5px;right:5px;background:rgba(0,0,0,.65);color:#fff;border:none;border-radius:8px;padding:4px 7px">'+(v.visibility==="private"?"私密":"公开")+'</button>':"")+'</div>';
      }).join("");
    }
    var profileTab = "works";
    $("profilePanel").innerHTML =
      '<div class="coverbg" '+(u.cover_url?'style="background-image:url('+esc(u.cover_url)+')"':"")+'></div>' +
      '<div style="display:flex;justify-content:space-between;margin-top:8px"><button class="ghostbtn" id="profileShare">分享主页</button>' +
      (isMe?'<button class="ghostbtn" id="openSettings">☰ 设置</button>':"")+'</div>' +
      '<div class="profilehead">' + avatarHtml(u) +
      '<div style="font-size:30px;font-weight:800;margin-top:10px" class="'+nameClass(u.name_style)+'">'+esc(u.name)+'</div>' +
      '<div class="hint">星语号 '+esc(u.xingyu_no)+' · LV'+u.level+(u.city ? " · 📍"+esc(u.city) : "")+(u.medals.length ? " · "+u.medals.join(" / ") : "")+'</div>' +
      (u.bio ? '<div>'+esc(u.bio)+'</div>' : "") +
      '<div class="stats"><div data-list="following" style="cursor:pointer"><b>'+d.stats.following+'</b>关注</div><div data-list="followers" style="cursor:pointer"><b>'+d.stats.followers+'</b>粉丝</div><div><b>'+d.stats.likes_received+'</b>获赞</div></div>' +
      (isMe ? '<div class="row" style="margin:8px 0"><button class="bigbtn" id="editProfile" style="flex:1">编辑资料</button><button class="ghostbtn" id="myDrafts" style="flex:1">草稿箱</button></div><div class="row" style="margin:6px 0"><input type="text" id="cityInput" placeholder="你的城市（同城用）" value="'+esc(u.city||"")+'"><button class="sendbtn" id="citySave">保存城市</button></div>' +
              '<div style="margin:10px 0;text-align:left"><button class="ghostbtn" id="changePassToggle" style="width:100%">🔑 修改密码</button>' +
              '<div id="changePassBox" style="display:none;margin-top:10px">' +
              '<label>旧密码</label><input type="password" id="oldPass" placeholder="现在的密码" autocomplete="current-password">' +
              '<label>新密码</label><input type="password" id="newPass" placeholder="至少 6 位" autocomplete="new-password">' +
              '<label>确认新密码</label><input type="password" id="confirmPass" placeholder="再输一次新密码" autocomplete="new-password">' +
              '<button class="bigbtn" id="changePassGo" style="width:100%">确认修改密码</button>' +
              '<p class="hint">改完其他设备自动退出登录，这台手机保持登录。忘记旧密码就退出后点「忘记密码」用恢复码重置。</p></div></div>' +
              '<button class="ghostbtn" id="logoutBtn">退出登录</button>'
            : '<div class="row"><button class="bigbtn" id="profileFollow" style="flex:1">'+(d.following?"已关注":"＋ 关注")+'</button><button class="ghostbtn" data-dm="'+u.id+'" style="flex:1">私信</button><button class="ghostbtn" id="profileBlock">拉黑</button></div>') +
      '</div>' +
      '<div class="ptabs"><div class="ptab on" data-ptab="works">作品 '+d.videos.length+'</div>' +
      '<div class="ptab" data-ptab="likes">喜欢 '+(d.liked_videos||[]).length+'</div>' +
      '<div class="ptab" data-ptab="favorites">收藏 '+(d.favorite_videos||[]).length+'</div>' +
      (isMe?'<div class="ptab" data-ptab="private">私密 '+(d.private_videos||[]).length+'</div>':"")+'</div>' +
      '<div id="profileGrid"></div>';
    function renderProfileGrid(){
      var list = profileTab==="works" ? d.videos : profileTab==="likes" ? (d.liked_videos||[]) : profileTab==="private" ? (d.private_videos||[]) : (d.favorite_videos||[]);
      $("profileGrid").innerHTML = list.length ? '<div class="grid">'+cellsOf(list)+'</div>'
        : '<p class="hint" style="text-align:center;margin-top:16px">这里还没有视频</p>';
      $("profilePanel").querySelectorAll("[data-ptab]").forEach(function(t){
        t.className = "ptab" + (t.getAttribute("data-ptab")===profileTab ? " on" : "");
      });
    }
    renderProfileGrid();
    $("profilePanel").querySelectorAll("[data-ptab]").forEach(function(t){
      t.onclick = function(){ profileTab = t.getAttribute("data-ptab"); renderProfileGrid(); };
    });
    var cs = $("citySave");
    if(cs) cs.onclick = function(){
      api("/api/profile", { method:"POST", body:{ city: $("cityInput").value.trim() } })
        .then(function(){ toast("城市已保存，去看同城吧 📍"); if(state.me) state.me.city = $("cityInput").value.trim(); })
        .catch(function(e){ toast(e.message); });
    };
    var fb = $("profileFollow");
    if(fb) fb.onclick = function(){
      if(!requireLogin()) return;
      api("/api/users/"+u.id+"/follow", { method:"POST", body:{} }).then(function(){ openProfile(u.id); })
        .catch(function(e){ toast(e.message); });
    };
    var blk=$("profileBlock"); if(blk) blk.onclick=function(){if(!requireLogin())return;
      api("/api/users/"+u.id+"/block",{method:"POST",body:{}}).then(function(d){toast(d.blocked?"已拉黑":"已取消拉黑");}).catch(function(e){toast(e.message);});};
    var cpt = $("changePassToggle");
    if(cpt) cpt.onclick = function(){
      var box = $("changePassBox");
      box.style.display = box.style.display==="none" ? "block" : "none";
    };
    var cpg = $("changePassGo");
    if(cpg) cpg.onclick = function(){
      var oldP = $("oldPass").value, newP = $("newPass").value, confP = $("confirmPass").value;
      if(!oldP) return toast("请填旧密码");
      if(newP.length < 6) return toast("新密码至少 6 位");
      if(newP !== confP) return toast("两次输入的新密码不一样");
      api("/api/auth/change-password", { method:"POST", body:{ old_password:oldP, new_password:newP, confirm_password:confP } })
        .then(function(d){
          toast(d.message || "密码已修改");
          $("oldPass").value = ""; $("newPass").value = ""; $("confirmPass").value = "";
          $("changePassBox").style.display = "none";
        }).catch(function(e){ toast(e.message); });
    };
    var lb = $("logoutBtn");
    if(lb) lb.onclick = function(){
      state.token=""; state.me=null; store.del("xingshi_token"); closeSheet("profileSheet"); toast("已退出"); loadFeed();
    };
  }).catch(function(e){ toast(e.message); });
}

// 分享面板
var shareVideoId = null;
function openShare(id){
  shareVideoId = id;
  $("shareHint").textContent = "链接：" + location.origin + "/#video-" + id;
  $("shareSheet").className = "sheet open";
}
function countShare(){
  if(!state.token || !shareVideoId) return;
  api("/api/videos/"+shareVideoId+"/share", { method:"POST", body:{} }).then(function(d){
    var el = $("shareCnt"+shareVideoId); if(el) el.textContent = d.shares;
  }).catch(function(){});
}
$("shareCopy").onclick = function(){
  var link = location.origin + "/#video-" + shareVideoId;
  if(navigator.clipboard) navigator.clipboard.writeText(link).then(function(){ toast("链接已复制，去分享吧 ↗"); });
  countShare(); closeSheet("shareSheet");
};
$("shareSystem").onclick = function(){
  var link = location.origin + "/#video-" + shareVideoId;
  if(navigator.share) navigator.share({ title:"星视 · 福音短视频", url:link }).catch(function(){});
  else if(navigator.clipboard) navigator.clipboard.writeText(link).then(function(){ toast("链接已复制 ↗"); });
  countShare(); closeSheet("shareSheet");
};
$("shareFriends").onclick = function(){ closeSheet("shareSheet"); openFriends(); };
// 各大平台分享：有官方分享链接的直达，没有的复制链接+打开平台粘贴
var PLATFORMS = {
  wechat:    { name:"微信",      open:"https://weixin.qq.com/", copyFirst:true },
  douyin:    { name:"抖音",      open:"https://www.douyin.com/", copyFirst:true },
  kuaishou:  { name:"快手",      open:"https://www.kuaishou.com/", copyFirst:true },
  xiaohongshu:{ name:"小红书",   open:"https://www.xiaohongshu.com/", copyFirst:true },
  xigua:     { name:"西瓜视频",  open:"https://www.ixigua.com/", copyFirst:true },
  bilibili:  { name:"B站",       open:"https://www.bilibili.com/", copyFirst:true },
  instagram: { name:"Instagram", open:"https://www.instagram.com/", copyFirst:true },
  youtube:   { name:"YouTube",   open:"https://www.youtube.com/upload", copyFirst:true },
  tiktok:    { name:"TikTok",    open:"https://www.tiktok.com/upload", copyFirst:true },
  weibo:     { name:"微博", share:function(u,t){ return "https://service.weibo.com/share/share.php?url="+u+"&title="+t; } },
  x:         { name:"X", share:function(u,t){ return "https://twitter.com/intent/tweet?url="+u+"&text="+t; } },
  facebook:  { name:"Facebook", share:function(u){ return "https://www.facebook.com/sharer/sharer.php?u="+u; } },
  qq:        { name:"QQ", share:function(u,t){ return "https://connect.qq.com/widget/shareqq/index.html?url="+u+"&title="+t; } },
  whatsapp:  { name:"WhatsApp", share:function(u,t){ return "https://wa.me/?text="+t+"%20"+u; } },
  telegram:  { name:"Telegram", share:function(u,t){ return "https://t.me/share/url?url="+u+"&text="+t; } }
};
$("shareGrid").addEventListener("click", function(ev){
  var b = ev.target.closest("[data-platform]"); if(!b) return;
  var cfg = PLATFORMS[b.getAttribute("data-platform")]; if(!cfg) return;
  var link = location.origin + "/#video-" + shareVideoId;
  var title = "星视 · 福音短视频";
  countShare();
  if(cfg.share){
    window.open(cfg.share(encodeURIComponent(link), encodeURIComponent(title)), "_blank");
    toast("已打开" + cfg.name + "分享页");
  } else {
    if(navigator.clipboard) navigator.clipboard.writeText(link).catch(function(){});
    toast("链接已复制，去" + cfg.name + "粘贴发送");
    window.open(cfg.open, "_blank");
  }
  closeSheet("shareSheet");
});

// 朋友页
function openFriends(){
  if(!requireLogin()) return;
  closePages(); setNav("friendsBtn"); $("friendsPage").className = "page open";
  $("friendsBody").innerHTML = '<p class="hint">加载中…</p>';
  api("/api/friends").then(function(d){
    var rows = d.friends.length ? d.friends.map(function(u){
      return '<div class="friendrow">' + avatarHtml(u) + '<div style="flex:1"><div class="'+nameClass(u.name_style)+
        '" style="font-weight:700">'+esc(u.name)+(u.mutual?' <span class="medal">互相关注</span>':"")+'</div>' +
        '<div class="who" style="font-size:13px;opacity:.75">星语号 '+esc(u.xingyu_no)+' · LV'+u.level+'</div></div></div>';
    }).join("") : '<p class="hint">还没关注朋友。去推荐里点作者头像旁的 ＋ 关注，朋友的视频会出现在这里。</p>';
    var cells = d.videos.map(function(v){
      var thumb = v.cover_url ? '<img src="'+esc(v.cover_url)+'" alt="">'
        : v.media_type==="image" ? '<img src="'+esc(v.media_url)+'" alt="">'
        : '<video src="'+esc(v.media_url)+'" preload="metadata" muted playsinline></video>';
      return '<div class="cell" data-open-video="'+v.id+'">'+thumb+'<span>♥ '+v.like_count+'</span></div>';
    }).join("");
    $("friendsBody").innerHTML = rows + (cells ? '<h3 style="margin:18px 0 4px">朋友的作品</h3><div class="grid">'+cells+'</div>' : "");
  }).catch(function(e){ toast(e.message); });
}
// 消息页
var NOTIF_TEXT = { like:"赞了你的视频", favorite:"收藏了你的视频", comment:"评论了你", follow:"关注了你" };
function openMessages(){
  if(!requireLogin()) return;
  closePages(); setNav("messagesBtn"); $("messagesPage").className = "page open";
  $("messagesBody").innerHTML = '<p class="hint">加载中…</p>';
  api("/api/notifications").then(function(d){
    updateBadge(0);
    $("messagesBody").innerHTML = d.notifications.length ? d.notifications.map(function(n){
      return '<div class="msgitem">' + avatarHtml(n.from) + '<div style="flex:1"><span class="'+nameClass(n.from.name_style)+
        '" style="font-weight:700">'+esc(n.from.name)+'</span> ' + (NOTIF_TEXT[n.type]||"") +
        (n.text ? '<div style="opacity:.8;font-size:14px;margin-top:2px">'+esc(n.text)+'</div>' : "") +
        '</div>' + (n.is_read ? "" : '<span class="dot"></span>') + '</div>';
    }).join("") : '<p class="hint">还没有消息。有人点赞、评论、关注你，会出现在这里。</p>';
    api("/api/notifications/read", { method:"POST", body:{} }).catch(function(){});
  }).catch(function(e){ toast(e.message); });
}
// 直播
var liveTimer = null, liveRoomId = null;
function stopLivePoll(){ if(liveTimer){ clearInterval(liveTimer); liveTimer = null; } }
function openLive(){
  stopLivePoll(); liveRoomId = null;
  $("liveSheet").className = "sheet open";
  $("livePanel").innerHTML = '<h3>📺 星视直播<button class="closeX" onclick="closeSheet(\\'liveSheet\\')">✕</button></h3><p class="hint">加载中…</p>';
  api("/api/live").then(function(d){
    var rooms = d.rooms.length ? d.rooms.map(function(r){
      return '<div class="liveroom" data-live-room="'+r.id+'">' + avatarHtml(r.host) +
        '<div style="flex:1"><span class="livetag">直播中</span> <b>'+esc(r.title)+'</b>' +
        '<div class="hint" style="margin:4px 0 0">'+esc(r.host.name)+' · '+r.views+' 人看过</div></div><span>›</span></div>';
    }).join("") : '<p class="hint">现在没人直播。开第一场福音直播，家人朋友进来聊天。</p>';
    $("livePanel").innerHTML = '<h3>📺 星视直播<button class="closeX" onclick="closeSheet(\\'liveSheet\\')">✕</button></h3>' + rooms +
      '<label>开播标题</label><div class="row"><input type="text" id="liveTitle" placeholder="比如：晚祷分享 · 诗篇23篇">' +
      '<button class="sendbtn" id="liveStart">开播</button></div>' +
      '<p class="hint" style="margin-top:10px">直播间是文字互动房：观众进来发消息，主播回复。真人视频推流需要流媒体服务器，后续接入。</p>';
    $("liveStart").onclick = function(){
      if(!requireLogin()) return;
      api("/api/live", { method:"POST", body:{ title: $("liveTitle").value.trim() } })
        .then(function(r){ enterLive(r.room.id); }).catch(function(e){ toast(e.message); });
    };
    $("livePanel").querySelectorAll("[data-live-room]").forEach(function(el){
      el.onclick = function(){ enterLive(el.getAttribute("data-live-room")); };
    });
  }).catch(function(e){ toast(e.message); });
}
function renderLive(d){
  var isHost = state.me && state.me.id === d.room.host_id;
  $("livePanel").innerHTML =
    '<h3><span class="livetag">直播中</span> '+esc(d.room.title)+'<button class="closeX" id="liveClose">✕</button></h3>' +
    '<p class="hint">主播 '+esc(d.room.host_name)+' · '+d.room.views+' 人看过' +
    (isHost ? ' <button class="ghostbtn" id="liveEnd" style="padding:4px 14px">结束直播</button>' : "") + '</p>' +
    '<div id="liveMsgs" style="max-height:46dvh;overflow-y:auto">' +
    (d.messages.length ? d.messages.map(function(m){
      return '<div class="comment"><div><span class="'+nameClass(m.author.name_style)+'" style="font-weight:700">'+
        esc(m.author.name)+'</span> <span class="txt">'+esc(m.content)+'</span></div></div>';
    }).join("") : '<p class="hint">还没有人说话，来打个招呼吧。</p>') + '</div>' +
    '<div class="row" style="margin-top:12px"><input type="text" id="liveInput" placeholder="说点什么…"><button class="sendbtn" id="liveSend">发送</button></div>';
  var box = $("liveMsgs"); box.scrollTop = box.scrollHeight;
  $("liveClose").onclick = function(){ stopLivePoll(); closeSheet("liveSheet"); };
  var end = $("liveEnd");
  if(end) end.onclick = function(){
    api("/api/live/"+liveRoomId+"/end", { method:"POST", body:{} })
      .then(function(){ stopLivePoll(); toast("直播已结束"); openLive(); }).catch(function(e){ toast(e.message); });
  };
  $("liveSend").onclick = function(){
    if(!requireLogin()) return;
    var text = $("liveInput").value.trim(); if(!text) return;
    api("/api/live/"+liveRoomId+"/messages", { method:"POST", body:{ content:text } })
      .then(renderLive).catch(function(e){ toast(e.message); });
  };
}
function enterLive(roomId){
  liveRoomId = roomId;
  var join = state.token
    ? api("/api/live/"+roomId+"/join", { method:"POST", body:{} })
    : api("/api/live/"+roomId+"/messages");
  join.then(function(d){
    renderLive(d);
    stopLivePoll();
    liveTimer = setInterval(function(){
      if(!$("liveSheet").classList.contains("open")){ stopLivePoll(); return; }
      api("/api/live/"+liveRoomId+"/messages").then(function(d2){
        if(d2.room.status !== "live"){ stopLivePoll(); toast("直播已结束"); openLive(); return; }
        var input = $("liveInput"), keep = input ? input.value : "";
        renderLive(d2);
        if(keep) $("liveInput").value = keep;
      }).catch(function(){});
    }, 4000);
  }).catch(function(e){ toast(e.message); });
}

// 全局点击委托
document.addEventListener("click", function(ev){
  var t;
  if((t = ev.target.closest("[data-like]"))){
    if(!requireLogin()) return;
    var id = t.getAttribute("data-like");
    api("/api/videos/"+id+"/like", { method:"POST", body:{} }).then(function(d){
      t.className = d.active ? "liked" : ""; $("likeCnt"+id).textContent = d.count;
    }).catch(function(e){ toast(e.message); });
  } else if((t = ev.target.closest("[data-fav]"))){
    if(!requireLogin()) return;
    var fid = t.getAttribute("data-fav");
    api("/api/videos/"+fid+"/favorite", { method:"POST", body:{} }).then(function(d){
      t.className = d.active ? "faved" : ""; $("favCnt"+fid).textContent = d.count;
      toast(d.active ? "已收藏 ★" : "已取消收藏");
    }).catch(function(e){ toast(e.message); });
  } else if((t = ev.target.closest("[data-comment]"))){
    openComments(t.getAttribute("data-comment"));
  } else if((t = ev.target.closest("[data-share]"))){
    openShare(t.getAttribute("data-share"));
  } else if((t = ev.target.closest("[data-follow]"))){
    if(!requireLogin()) return;
    api("/api/users/"+t.getAttribute("data-follow")+"/follow", { method:"POST", body:{} }).then(function(d){
      t.textContent = d.following ? "✓" : "＋"; toast(d.following ? "关注成功" : "已取消关注");
    }).catch(function(e){ toast(e.message); });
  } else if((t = ev.target.closest("[data-profile]"))){
    openProfile(t.getAttribute("data-profile"));
  } else if((t = ev.target.closest("[data-tag]"))){
    closeSheet("searchSheet"); setTab("foryou");
    loadFeed("&tag=" + encodeURIComponent(t.getAttribute("data-tag")));
  } else if((t = ev.target.closest("[data-open-video]"))){
    closeSheet("profileSheet"); setTab("foryou");
  } else if(ev.target.classList && ev.target.classList.contains("sheet")){
    ev.target.className = "sheet";
  }
});
$("tabForYou").onclick = function(){ setTab("foryou"); };
$("tabFollowing").onclick = function(){ if(requireLogin()) setTab("following"); };
$("tabCity").onclick = function(){ if(requireLogin()) setTab("city"); };
$("liveBtn").onclick = openLive;
$("homeBtn").onclick = function(){ setTab("foryou"); };
$("friendsBtn").onclick = openFriends;
$("messagesBtn").onclick = openMessages;
$("publishBtn").onclick = openPublish;
$("meBtn").onclick = function(){ if(requireLogin()){ setNav("meBtn"); openProfile(state.me.id); } };
$("searchBtn").onclick = function(){ $("searchSheet").className = "sheet open"; };
$("searchGo").onclick = function(){
  var q = $("searchInput").value.trim(); if(!q) return;
  api("/api/users/search?q=" + encodeURIComponent(q)).then(function(d){
    $("searchUsers").innerHTML = d.users.length ? d.users.map(function(u){
      return '<div class="comment">' + avatarHtml(u) + '<div><div class="'+nameClass(u.name_style)+
        '" style="font-weight:700">'+esc(u.name)+'</div><div class="who">星语号 '+esc(u.xingyu_no)+' · LV'+u.level+'</div></div></div>';
    }).join("") : '<p class="hint">没找到这个用户，下面是相关视频。</p>';
  }).catch(function(){});
  state.tab = "foryou";
  $("tabForYou").className = "tab on"; $("tabFollowing").className = "tab"; $("tabCity").className = "tab";
  closePages(); setNav("homeBtn");
  loadFeed("&q=" + encodeURIComponent(q));
  toast("相关视频已在信息流，关掉搜索就能上下滑看");
};

// 启动：恢复登录（安全存储，拦 localStorage 也不白屏）
if(state.token){
  api("/api/me").then(function(d){ state.me = d.user; updateBadge(d.user.unread||0); }).catch(function(){
    state.token=""; store.del("xingshi_token");
  }).then(loadFeed);
} else loadFeed();

// ===== v3.0 设置 / 编辑资料 / 私信 / 搜索 / 剪辑 =====
state.pubFilter="";
function setRow(icon,title,sub,id){return '<button class="setrow" id="'+id+'"><span>'+icon+' '+title+(sub?'<small>'+sub+'</small>':"")+'</span><b>›</b></button>';}
function toggleRow(title,sub,key,val){return '<div class="setrow"><span>'+title+'<small>'+sub+'</small></span><div class="switch '+(val==="1"?"on":"")+'" data-setting="'+key+'"><i></i></div></div>';}
function openSettings(){
  if(!requireLogin())return; $("settingsSheet").className="sheet open";
  $("settingsPanel").innerHTML='<h3>设置<button class="closeX" onclick="closeSheet(\\'settingsSheet\\')">✕</button></h3><p class="hint">加载中…</p>';
  Promise.all([api("/api/me"),api("/api/settings")]).then(function(rs){
    var me=rs[0].user,st=rs[1].settings; state.me=me;
    $("settingsPanel").innerHTML='<h3>设置<button class="closeX" onclick="closeSheet(\\'settingsSheet\\')">✕</button></h3>'+
    '<p class="hint">'+esc(me.name)+' · 星语号 '+esc(me.xingyu_no)+' · LV'+me.level+'</p>'+
    '<h4 style="margin:14px 0 8px">账号与安全</h4>'+
    setRow("👤","编辑资料","头像、背景、昵称、简介、城市","setEdit")+
    setRow("🔑","修改密码","旧密码验证后修改","setPass")+
    setRow("📱","绑定手机号",me.phone?("已绑 "+esc(me.phone)):"未绑定，绑了能手机号登录","setBindPhone")+
    setRow("📧","绑定邮箱",me.email?("已绑 "+esc(me.email)):"未绑定，绑了能邮箱登录","setBindEmail")+
    setRow("🛟","恢复码","重新生成，旧恢复码作废","setRecovery")+
    setRow("🌐","各大平台登录","Google/GitHub已开通，其余待开通说明","setOauth")+
    '<h4 style="margin:14px 0 8px">隐私</h4>'+
    toggleRow("私密账号","开启后主页标注私密","private_account",st.private_account)+
    toggleRow("喜欢/收藏仅自己可见","别人看不到你的喜欢和收藏","likes_private",st.likes_private)+
    toggleRow("允许私信","关闭后别人不能给你发私信","allow_dm",st.allow_dm==="0"?"0":"1")+
    toggleRow("显示在线状态","朋友页显示在线","show_online",st.show_online)+
    '<h4 style="margin:14px 0 8px">通知</h4>'+
    toggleRow("点赞通知","有人赞你时提醒","notify_like",st.notify_like==="0"?"0":"1")+
    toggleRow("评论通知","有人评论你时提醒","notify_comment",st.notify_comment==="0"?"0":"1")+
    toggleRow("关注通知","有人关注你时提醒","notify_follow",st.notify_follow==="0"?"0":"1")+
    '<h4 style="margin:14px 0 8px">通用</h4>'+
    toggleRow("自动播放","滑到视频自动播放","autoplay",st.autoplay==="0"?"0":"1")+
    toggleRow("省流量模式","降低预加载","data_saver",st.data_saver)+
    setRow("🧹","清理缓存","清理本机草稿和临时数据","setCache")+
    setRow("ℹ️","关于星视","版本 3.2.0 · © song / 福音传递爱 · 星语","setAbout")+
    setRow("📄","用户协议与隐私说明","原创品牌，合法公开片源","setTerms")+
    '<button class="bigbtn" id="setLogout" style="width:100%;margin-top:14px">退出登录</button>';
    $("setEdit").onclick=function(){closeSheet("settingsSheet");openEditProfile();};
    $("setPass").onclick=function(){closeSheet("settingsSheet");openProfile(me.id);setTimeout(function(){var t=$("changePassToggle");if(t)t.click();},500);};
    $("setBindPhone").onclick=function(){var v=prompt("输入要绑定的手机号");if(v)api("/api/auth/bind",{method:"POST",body:{phone:v}}).then(function(){toast("手机号已绑定");openSettings();}).catch(function(e){toast(e.message);});};
    $("setBindEmail").onclick=function(){var v=prompt("输入要绑定的邮箱");if(v)api("/api/auth/bind",{method:"POST",body:{email:v}}).then(function(){toast("邮箱已绑定");openSettings();}).catch(function(e){toast(e.message);});};
    $("setRecovery").onclick=function(){if(confirm("重新生成恢复码？旧恢复码立刻作废"))api("/api/auth/recovery-code",{method:"POST",body:{}}).then(function(d){alert("新恢复码（只显示一次，请保存）：\\n"+d.recovery_code);}).catch(function(e){toast(e.message);});};
    $("setOauth").onclick=function(){window.open("/oauth-setup","_blank");};
    $("setCache").onclick=function(){try{localStorage.removeItem("xingshi_draft");}catch(e){} toast("缓存已清理");};
    $("setAbout").onclick=function(){alert("星视 · 福音短视频 v3.2.0\\n原创品牌 © song / 福音传递爱 · 星语\\n与星聊同账号，影视只接合法公开片源与用户上传。");};
    $("setTerms").onclick=function(){alert("用户协议与隐私说明：账号数据存于你的服务器数据库；不要上传侵权内容；私密作品仅自己可见；可随时退出登录、改密码、拉黑和举报。");};
    $("setLogout").onclick=function(){state.token="";state.me=null;store.del("xingshi_token");closeSheet("settingsSheet");closeSheet("profileSheet");toast("已退出");loadFeed();};
    $("settingsPanel").querySelectorAll("[data-setting]").forEach(function(el){el.onclick=function(){
      var on=el.classList.contains("on")?"0":"1";var body={};body[el.getAttribute("data-setting")]=on;
      api("/api/settings",{method:"POST",body:body}).then(function(){el.classList.toggle("on",on==="1");toast("已保存");}).catch(function(e){toast(e.message);});
    };});
  }).catch(function(e){toast(e.message);});
}
var avatarPre=null,bgPre=null;
function openEditProfile(){
  if(!requireLogin())return; $("editSheet").className="sheet open";
  api("/api/me").then(function(d){var me=d.user;state.me=me;
    $("editPanel").innerHTML='<h3>编辑资料<button class="closeX" onclick="closeSheet(\\'editSheet\\')">✕</button></h3>'+
    '<div style="text-align:center">'+avatarHtml(me)+'<div class="hint">星语号 '+esc(me.xingyu_no)+'（不可改）</div></div>'+
    '<label>更换头像</label><input type="file" id="editAvatar" accept="image/*" style="margin-bottom:12px">'+
    '<label>主页背景图</label><input type="file" id="editBg" accept="image/*" style="margin-bottom:12px">'+
    '<label>昵称</label><input type="text" id="editName" value="'+esc(me.name)+'">'+
    '<label>简介</label><textarea id="editBio" placeholder="介绍一下自己…">'+esc(me.bio||"")+'</textarea>'+
    '<label>城市（同城用）</label><input type="text" id="editCity" value="'+esc(me.city||"")+'" placeholder="比如：濮阳">'+
    '<button class="bigbtn" id="editSave" style="width:100%">保存</button>';
    avatarPre=null;bgPre=null;
    $("editAvatar").onchange=function(){var f=this.files[0];if(f)avatarPre=compressImage(f).then(uploadFile);};
    $("editBg").onchange=function(){var f=this.files[0];if(f)bgPre=compressImage(f).then(uploadFile);};
    $("editSave").onclick=function(){
      Promise.all([avatarPre?avatarPre.catch(function(){return null;}):null,bgPre?bgPre.catch(function(){return null;}):null]).then(function(keys){
        return api("/api/profile",{method:"POST",body:{name:$("editName").value.trim(),bio:$("editBio").value.trim(),city:$("editCity").value.trim(),avatar_key:keys[0],cover_key:keys[1]}});
      }).then(function(r){state.me=r.user;toast("资料已保存");closeSheet("editSheet");openProfile(r.user.id);}).catch(function(e){toast(e.message);});
    };
  }).catch(function(e){toast(e.message);});
}
function openDm(userId){
  if(!requireLogin())return; $("dmSheet").className="sheet open"; $("dmPanel").innerHTML='<p class="hint">加载中…</p>';
  api("/api/dm/"+userId).then(function(d){
    $("dmPanel").innerHTML='<h3>'+esc(d.other?d.other.name:"私信")+'<button class="closeX" onclick="closeSheet(\\'dmSheet\\')">✕</button></h3>'+
    '<div style="max-height:52dvh;overflow-y:auto">'+(d.messages.length?d.messages.map(function(m){
      return '<div class="'+(m.from_id===state.me.id?"dmme":"dmother")+'" style="margin:9px 0"><span class="txt">'+esc(m.content)+'</span></div>';}).join(""):'<p class="hint">还没有私信，打个招呼吧。</p>')+'</div>'+
    '<div class="row" style="margin-top:12px"><input type="text" id="dmInput" placeholder="发私信…"><button class="sendbtn" id="dmSend">发送</button></div>';
    $("dmSend").onclick=function(){var t=$("dmInput").value.trim();if(!t)return;
      api("/api/dm/"+userId,{method:"POST",body:{content:t}}).then(function(){openDm(userId);}).catch(function(e){toast(e.message);});};
  }).catch(function(e){toast(e.message);});
}
function openUserList(userId,kind){
  $("listSheet").className="sheet open";$("listPanel").innerHTML='<p class="hint">加载中…</p>';
  api("/api/users/"+userId+"/"+kind).then(function(d){
    $("listPanel").innerHTML='<h3>'+(kind==="followers"?"粉丝":"关注")+'<button class="closeX" onclick="closeSheet(\\'listSheet\\')">✕</button></h3>'+
    (d.users.length?d.users.map(function(u){return '<div class="friendrow">'+avatarHtml(u)+'<div style="flex:1"><b class="'+nameClass(u.name_style)+'">'+esc(u.name)+'</b><div class="hint">星语号 '+esc(u.xingyu_no)+' · LV'+u.level+'</div></div><button class="ghostbtn" data-dm="'+u.id+'">私信</button></div>';}).join(""):'<p class="hint">还没有人。</p>');
  }).catch(function(e){toast(e.message);});
}
// 消息页：通知 + 私信入口
var _openMessages=openMessages;
openMessages=function(){
  if(!requireLogin())return; closePages();setNav("messagesBtn");$("messagesPage").className="page open";
  $("messagesBody").innerHTML='<div class="ptabs"><div class="ptab on" id="msgTabNotif">通知</div><div class="ptab" id="msgTabDm">私信</div></div><div id="msgContent"><p class="hint">加载中…</p></div>';
  function showNotif(){api("/api/notifications").then(function(d){updateBadge(0);
    $("msgContent").innerHTML=d.notifications.length?d.notifications.map(function(n){
      return '<div class="msgitem">'+avatarHtml(n.from)+'<div style="flex:1"><b class="'+nameClass(n.from.name_style)+'">'+esc(n.from.name)+'</b> '+(NOTIF_TEXT[n.type]||(n.type==="dm"?"给你发了私信":""))+(n.text?'<div style="opacity:.8">'+esc(n.text)+'</div>':"")+'</div>'+(n.is_read?"":'<span class="dot"></span>')+'</div>';}).join(""):'<p class="hint">还没有通知。</p>';
    api("/api/notifications/read",{method:"POST",body:{}}).catch(function(){});}).catch(function(e){toast(e.message);});}
  function showDm(){api("/api/dm").then(function(d){
    $("msgContent").innerHTML=d.threads.length?d.threads.map(function(t){
      return '<div class="msgitem" data-dm="'+t.user.id+'" style="cursor:pointer">'+avatarHtml(t.user)+'<div style="flex:1"><b class="'+nameClass(t.user.name_style)+'">'+esc(t.user.name)+'</b><div style="opacity:.8">'+esc(t.last)+'</div></div>'+(t.unread?'<span class="dot"></span>':"")+'</div>';}).join(""):'<p class="hint">还没有私信。去作者主页点私信，或朋友页找人。</p>';}).catch(function(e){toast(e.message);});}
  $("msgTabNotif").onclick=function(){this.className="ptab on";$("msgTabDm").className="ptab";showNotif();};
  $("msgTabDm").onclick=function(){this.className="ptab on";$("msgTabNotif").className="ptab";showDm();};
  showNotif();
};
// 搜索综合
$("searchGo").onclick=function(){
  var q=$("searchInput").value.trim();if(!q)return;
  api("/api/search?q="+encodeURIComponent(q)).then(function(d){
    $("searchUsers").innerHTML='<h4>用户</h4>'+(d.users.length?d.users.map(function(u){
      return '<div class="friendrow">'+avatarHtml(u)+'<div style="flex:1"><b class="'+nameClass(u.name_style)+'">'+esc(u.name)+'</b><div class="hint">星语号 '+esc(u.xingyu_no)+' · LV'+u.level+'</div></div></div>';}).join(""):'<p class="hint">没找到用户</p>');
    $("searchTopics").innerHTML='<h4 style="margin-top:12px">话题</h4>'+(d.topics.length?d.topics.map(function(t){
      return '<button class="chip" data-tag="'+esc(t.tag)+'">#'+esc(t.tag)+' · '+t.count+'</button> ';}).join(""):'<p class="hint">没找到话题，下面看相关视频</p>');
  }).catch(function(){});
  state.tab="foryou";$("tabForYou").className="tab on";$("tabFollowing").className="tab";$("tabCity").className="tab";
  closePages();setNav("homeBtn");loadFeed("&q="+encodeURIComponent(q));
  toast("相关视频在信息流，关搜索上下滑看");
};
document.querySelectorAll("[data-stab]").forEach(function(t){t.onclick=function(){
  document.querySelectorAll("[data-stab]").forEach(function(x){x.className="ptab";});t.className="ptab on";
  var k=t.getAttribute("data-stab");
  $("searchUsers").style.display=(k==="all"||k==="users")?"block":"none";
  $("searchTopics").style.display=(k==="all"||k==="topics")?"block":"none";
  if(k==="videos")$("searchGo").click();
};});
// 发布剪辑/定位/草稿/滤镜
$("pubFile").addEventListener("change",function(){previewPub(this.files[0]);});
$("pubCapture").addEventListener("change",function(){previewPub(this.files[0]);});
function previewPub(f){if(!f||!f.type.startsWith("video/"))return;var v=$("pubPreview");v.src=URL.createObjectURL(f);v.style.display="block";$("trimBox").style.display="block";
  v.onloadedmetadata=function(){var d=Math.floor(v.duration||0);$("trimStart").max=d;$("trimEnd").max=d;$("trimEnd").value=d;$("trimEndVal").textContent=d;};}
$("trimStart").oninput=function(){$("trimStartVal").textContent=this.value;$("pubPreview").currentTime=+this.value;};
$("trimEnd").oninput=function(){$("trimEndVal").textContent=this.value;};
$("pubSpeed").onchange=function(){$("pubPreview").playbackRate=+this.value;};
$("filterChips").addEventListener("click",function(ev){var b=ev.target.closest("[data-filter]");if(!b)return;state.pubFilter=b.getAttribute("data-filter");
  this.querySelectorAll(".chip").forEach(function(c){c.className="chip";});b.className="chip on";
  var map={warm:"sepia(.4) saturate(1.3)",gold:"sepia(.6) hue-rotate(-10deg) saturate(1.5)",ice:"saturate(.8) hue-rotate(15deg) brightness(1.1)",mono:"grayscale(1)"};
  $("pubPreview").style.filter=map[state.pubFilter]||"";});
$("pubLocate").onclick=function(){if(!navigator.geolocation)return toast("这台手机不支持定位");
  navigator.geolocation.getCurrentPosition(function(pos){$("pubLocation").value="📍 "+pos.coords.latitude.toFixed(3)+","+pos.coords.longitude.toFixed(3);toast("已定位，可改成城市名");},
  function(){toast("定位被拒绝，可手动填城市");});};
$("pubDraft").onclick=function(){try{localStorage.setItem("xingshi_draft",JSON.stringify({title:$("pubTitle").value,caption:$("pubCaption").value,tags:$("pubTags").value,bible:$("pubBible").value,location:$("pubLocation").value,visibility:$("pubVisibility").value}));toast("草稿已存本机");}catch(e){toast("草稿保存失败");}};
$("pubDraftLoad").onclick=function(){try{var d=JSON.parse(localStorage.getItem("xingshi_draft")||"null");if(!d)return toast("没有草稿");
  $("pubTitle").value=d.title||"";$("pubCaption").value=d.caption||"";$("pubTags").value=d.tags||"";$("pubBible").value=d.bible||"";$("pubLocation").value=d.location||"";$("pubVisibility").value=d.visibility||"public";toast("草稿已打开，重新选视频发布");}catch(e){toast("草稿读取失败");}};
$("commentEmoji").addEventListener("click",function(ev){if(ev.target.classList.contains("chip"))$("commentInput").value+=ev.target.textContent;});
// 全局新入口委托
document.addEventListener("click",function(ev){
  var t;
  if(ev.target.id==="openSettings")openSettings();
  else if(ev.target.id==="editProfile")openEditProfile();
  else if(ev.target.id==="myDrafts"){closeSheet("profileSheet");openPublish();setTimeout(function(){$("pubDraftLoad").click();},100);}
  else if(ev.target.id==="profileShare"){var link=location.origin+"/#user-"+(state.me?state.me.id:"");if(navigator.clipboard)navigator.clipboard.writeText(link);toast("主页链接已复制");}
  else if(ev.target.id==="profileDm"){var uid=ev.target.closest(".panel")?null:null; /* handled below via data */}
  else if((t=ev.target.closest("[data-dm]")))openDm(t.getAttribute("data-dm"));
  else if((t=ev.target.closest("[data-list]"))){var pid=state.profileUserId;if(pid)openUserList(pid,t.getAttribute("data-list"));}
  else if((t=ev.target.closest("[data-vis]"))){ev.stopPropagation();var cur=t.getAttribute("data-cur");var next=cur==="private"?"public":"private";
    api("/api/videos/"+t.getAttribute("data-vis")+"/visibility",{method:"POST",body:{visibility:next}}).then(function(){toast(next==="private"?"已设私密，仅自己可见":"已公开");if(state.me)openProfile(state.me.id);}).catch(function(e){toast(e.message);});}
});
</script></body></html>`;
