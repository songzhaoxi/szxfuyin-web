
const CATEGORIES = ["办公效率","学习教育","生活服务","商业经营","创作写作","编程开发","健康常识","游戏娱乐","福音信仰","其他综合"];
let ready=false;
async function ensure(db){ if(ready) return;
 const stmts=[
 `CREATE TABLE IF NOT EXISTS day_users(id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT UNIQUE NOT NULL,email TEXT DEFAULT '',name TEXT NOT NULL,pass_hash TEXT NOT NULL,salt TEXT NOT NULL,recovery_hash TEXT NOT NULL,created_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS day_sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS day_tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,title TEXT NOT NULL,category TEXT NOT NULL,priority INTEGER DEFAULT 2,due TEXT DEFAULT '',done INTEGER DEFAULT 0,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS day_habits(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,name TEXT NOT NULL,streak INTEGER DEFAULT 0,total INTEGER DEFAULT 0,last_done TEXT DEFAULT '',created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS day_focus(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,minutes INTEGER NOT NULL,note TEXT DEFAULT '',day TEXT NOT NULL,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS day_notes(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,title TEXT NOT NULL,body TEXT DEFAULT '',created_at INTEGER NOT NULL)`
 ];
 for(const s of stmts) await db.prepare(s).run();
 
 ready=true; }
const enc=new TextEncoder();
async function sha(s){const b=await crypto.subtle.digest("SHA-256",enc.encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");}
function rand(n){const a="ABCDEFGHJKMNPQRSTUVWXYZ23456789";let s="";const buf=new Uint8Array(n);crypto.getRandomValues(buf);for(const x of buf)s+=a[x%a.length];return s;}
const now=()=>Date.now();
const bjDate=(t=now())=>new Date(t+8*3600e3).toISOString().slice(0,10);
function json(d,st=200){return new Response(JSON.stringify(d),{status:st,headers:{"content-type":"application/json;charset=utf-8","cache-control":"no-store"}});}
const bad=(m,st=400)=>json({ok:false,error:m},st);
async function body(req){try{return await req.json();}catch{return{};}}
async function auth(db,req){const t=(req.headers.get("authorization")||"").replace(/^Bearer\s+/,"");if(!t)return null;
 const row=await db.prepare(`SELECT u.* FROM day_sessions s JOIN day_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(await sha(t),now()).first();return row||null;}
async function makeSession(db,uid){const t=rand(40);await db.prepare("INSERT INTO day_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await sha(t),uid,now()+30*864e5).run();return t;}
const pubUser=u=>({id:u.id,phone:u.phone,email:u.email,name:u.name});
const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>衡日程 DayPilot</title><link rel="manifest" href="/manifest.json"><meta name="theme-color" content="#f59e0b">
<style>*{box-sizing:border-box}body{margin:0;font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;font-size:19px;line-height:1.55;background:#0f172a;color:#f1f5f9}
header{position:sticky;top:0;background:#111c33;border-bottom:3px solid #f59e0b;padding:10px 14px;z-index:5}
.logo{font-size:27px;font-weight:800;color:#fbbf24} .slogan{font-size:17px;color:#cbd5e1}
nav{display:flex;gap:8px;overflow-x:auto;padding:8px 0 2px;white-space:nowrap}
nav a{color:#fff;text-decoration:none;background:#1e3a5f;padding:8px 16px;border-radius:999px;font-size:18px}
main{max-width:1180px;margin:0 auto;padding:16px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px}
.card{background:#1e293b;border:1px solid #334155;border-radius:16px;padding:16px}
.card h3{margin:4px 0;font-size:22px} .muted{color:#94a3b8;font-size:16px}
input,select,textarea{width:100%;font-size:19px;padding:12px;margin:6px 0;border-radius:10px;border:1px solid #475569;background:#0b1220;color:#fff}
button{font-size:19px;padding:11px 20px;margin:6px 4px 6px 0;border:0;border-radius:10px;background:#f59e0b;color:#111;font-weight:700;cursor:pointer}
button.alt{background:#334155;color:#fff} .tag{display:inline-block;background:#164e63;padding:2px 10px;border-radius:999px;font-size:15px;margin:2px}
#msg{background:#14532d;padding:12px;border-radius:10px;display:none;margin:10px 0;white-space:pre-wrap}
footer{text-align:center;color:#94a3b8;padding:24px;font-size:16px}</style></head><body>
<header><div class="logo">衡日程 DayPilot</div><div class="slogan">日程 · 习惯 · 专注 · 笔记，可安装到手机桌面</div>
<nav><a href="#tasks">任务</a><a href="#habits">习惯</a><a href="#focus">专注</a><a href="#notes">笔记</a><a href="#authbox">账号</a></nav></header><main>
<div id="msg"></div>
<section class="card" id="authbox"><h3>账号（手机号注册 / 邮箱也可登录）</h3>
<div class="grid"><div><input id="phone" placeholder="手机号：1开头11位，如13800000001"><input id="email" placeholder="邮箱（可选，也可登录）">
<input id="name" placeholder="昵称"><input id="pw" type="password" placeholder="密码至少6位">
<button onclick="doRegister()">注册</button><button class="alt" onclick="doLogin()">登录</button>
<button class="alt" onclick="doReset()">恢复码找回密码</button><button class="alt" onclick="doChange()">改密码</button>
<button class="alt" onclick="logout()">退出</button><div id="who" class="muted"></div></div>
<div><p>各大平台登录入口：</p><p><span class="tag">微信 待开通</span><span class="tag">QQ 待开通</span><span class="tag">抖音 待开通</span><span class="tag">GitHub 待开通</span><span class="tag">Google 待开通</span><span class="tag">Apple 待开通</span></p>
<p class="muted">短信验证码未付费开通，不假装能发；忘记密码用注册时保存的恢复码找回。平台登录需配置永久免费密钥后开通，未开通前如实标注。</p></div></div></section>
<section class="card"><h2>今日总览</h2><div id="summary">登录后显示</div>
 <p class="muted">安装到桌面：手机浏览器菜单里点「添加到主屏幕」，就能像App一样打开（PWA）。</p></section>
 <section class="card" id="tasks"><h2>任务</h2>
 <input id="ttitle" placeholder="任务，如：给客户回电话"><select id="tcat"></select>
 <input id="tdue" type="date"><button onclick="addTask()">添加任务</button><div id="taskbox"></div></section>
 <section class="card" id="habits"><h2>习惯打卡</h2>
 <input id="hname" placeholder="新习惯，如：晨读10分钟"><button onclick="addHabit()">添加习惯</button><div id="habitbox"></div></section>
 <section class="card" id="focus"><h2>专注计时</h2><div id="timer" style="font-size:44px;font-weight:800">25:00</div>
 <button onclick="startFocus()">开始25分钟专注</button><button class="alt" onclick="stopFocus()">结束并记录</button></section>
 <section class="card" id="notes"><h2>笔记</h2>
 <input id="ntitle" placeholder="笔记标题"><textarea id="nbody" rows="3" placeholder="内容"></textarea>
 <button onclick="addNote()">保存笔记</button><div id="notebox"></div></section>
</main><footer>© song · 衡日程 DayPilot 原创品牌与代码 · 综合分类，大众可用</footer>
<script>
let token=""; try{token=localStorage.getItem("tk")||"";}catch(e){}
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
function show(m){const e=$("msg");e.style.display="block";e.textContent=m;}
async function api(path,opt={}){const h={"content-type":"application/json"};if(token)h.authorization="Bearer "+token;
 const r=await fetch(path,{method:opt.method||"GET",headers:h,body:opt.body?JSON.stringify(opt.body):undefined});
 const d=await r.json().catch(()=>({})); if(!d.ok) throw new Error(d.error||("请求失败 "+r.status)); return d;}
async function doRegister(){try{const d=await api("/api/register",{method:"POST",body:{phone:$("phone").value,email:$("email").value,name:$("name").value,password:$("pw").value}});
 token=d.token;try{localStorage.setItem("tk",token);}catch(e){} show("注册成功！恢复码（请截图保存）："+d.recovery_code);refresh();}catch(e){show(e.message);}}
async function doLogin(){try{const acc=$("phone").value||$("email").value;const d=await api("/api/login",{method:"POST",body:{account:acc,password:$("pw").value}});
 token=d.token;try{localStorage.setItem("tk",token);}catch(e){} show("登录成功，欢迎 "+d.user.name);refresh();}catch(e){show(e.message);}}
async function doReset(){const code=prompt("输入恢复码");if(!code)return;const np=prompt("输入新密码（至少6位）");if(!np)return;
 try{const d=await api("/api/reset",{method:"POST",body:{phone:$("phone").value,recovery_code:code,new_password:np}});
 show("已重置，新恢复码请保存："+d.recovery_code);}catch(e){show(e.message);}}
async function doChange(){const np=prompt("输入新密码（至少6位）");if(!np)return;
 try{await api("/api/change-password",{method:"POST",body:{old_password:$("pw").value,new_password:np}});show("密码已修改");}catch(e){show(e.message);}}
function logout(){token="";try{localStorage.removeItem("tk");}catch(e){} show("已退出");refresh();}
async function refresh(){try{const d=await api("/api/me");$("who").textContent="已登录："+d.user.name+"（"+d.user.phone+"）";}
 catch(e){$("who").textContent="未登录：浏览公开内容可以，使用个人功能请先注册/登录。";}
 if(window.loadAll) loadAll();}

if("serviceWorker" in navigator)navigator.serviceWorker.register("/sw.js").catch(()=>{});
let timerId=null,remain=1500,startedAt=0;
async function loadAll(){$("tcat").innerHTML=["办公效率","学习教育","生活服务","商业经营","创作写作","编程开发","健康常识","游戏娱乐","福音信仰","其他综合"].map(c=>\`<option>\${c}</option>\`).join("");
 if(!token)return;
 try{const s=await api("/api/summary");
 $("summary").innerHTML=\`\${s.today} · 任务完成 \${s.tasks_done}/\${s.tasks_total} · 今日专注 \${s.focus_minutes_today} 分钟（\${s.focus_sessions_today} 次）· 习惯打卡 \${s.habits_done_today}/\${s.habits_total}\`;
 const t=await api("/api/tasks");
 $("taskbox").innerHTML=t.tasks.map(x=>\`<div class="card"><b>\${x.done?"✅":"⬜"} \${esc(x.title)}</b>
 <span class="tag">\${esc(x.category)}</span>\${x.due?\`<span class="tag">截止 \${esc(x.due)}</span>\`:""}
 <button class="alt" onclick="toggleTask(\${x.id},\${x.done?0:1})">\${x.done?"取消":"完成"}</button>
 <button class="alt" onclick="delTask(\${x.id})">删除</button></div>\`).join("")||"<p class=muted>暂无任务</p>";
 const h=await api("/api/habits");
 $("habitbox").innerHTML=h.habits.map(x=>\`<div class="card"><b>\${esc(x.name)}</b> 连续 \${x.streak} 天 · 共 \${x.total} 次
 \${x.last_done===h.today?"<span class=tag>今天已打卡</span>":\`<button onclick="checkin(\${x.id})">今日打卡</button>\`}</div>\`).join("")||"<p class=muted>暂无习惯</p>";
 const n=await api("/api/notes");
 $("notebox").innerHTML=n.notes.map(x=>\`<div class="card"><h3>\${esc(x.title)}</h3><p>\${esc(x.body)}</p></div>\`).join("")||"<p class=muted>暂无笔记</p>";
 }catch(e){show(e.message);}}
async function addTask(){try{await api("/api/tasks",{method:"POST",body:{title:$("ttitle").value,category:$("tcat").value,due:$("tdue").value}});$("ttitle").value="";loadAll();}catch(e){show(e.message);}}
async function toggleTask(id,done){try{await api(\`/api/tasks/\${id}\`,{method:"PUT",body:{done}});loadAll();}catch(e){show(e.message);}}
async function delTask(id){try{await api(\`/api/tasks/\${id}\`,{method:"DELETE"});loadAll();}catch(e){show(e.message);}}
async function addHabit(){try{await api("/api/habits",{method:"POST",body:{name:$("hname").value}});$("hname").value="";loadAll();}catch(e){show(e.message);}}
async function checkin(id){try{const d=await api(\`/api/habits/\${id}/checkin\`,{method:"POST",body:{}});show("打卡成功，连续 "+d.streak+" 天");loadAll();}catch(e){show(e.message);}}
function startFocus(){if(timerId)return;remain=1500;startedAt=Date.now();
 timerId=setInterval(()=>{remain--;const m=String(Math.floor(remain/60)).padStart(2,"0"),s=String(remain%60).padStart(2,"0");
 $("timer").textContent=m+":"+s;if(remain<=0)stopFocus();},1000);show("专注开始，加油！");}
async function stopFocus(){if(!timerId)return;clearInterval(timerId);timerId=null;
 const mins=Math.max(1,Math.round((Date.now()-startedAt)/60000));
 try{await api("/api/focus",{method:"POST",body:{minutes:mins}});show("已记录专注 "+mins+" 分钟");loadAll();}catch(e){show(e.message);}}
async function addNote(){try{await api("/api/notes",{method:"POST",body:{title:$("ntitle").value,body:$("nbody").value}});
 $("ntitle").value="";$("nbody").value="";show("笔记已保存");loadAll();}catch(e){show(e.message);}}

refresh();
</script></body></html>`;

async function productRoute(req,url,env,user){const path=url.pathname,db=env.DB;
 if(path==="/manifest.json")return new Response(JSON.stringify({name:"衡日程 DayPilot",short_name:"衡日程",
  start_url:"/",display:"standalone",background_color:"#0f172a",theme_color:"#f59e0b",
  icons:[{src:"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='20' fill='%23f59e0b'/%3E%3Ctext x='50' y='68' font-size='52' text-anchor='middle'%3E衡%3C/text%3E%3C/svg%3E",sizes:"any",type:"image/svg+xml"}]}),
  {headers:{"content-type":"application/manifest+json"}});
 if(path==="/sw.js")return new Response(
  "const C='daypilot-v1';self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.add('/')));self.skipWaiting();});"+
  "self.addEventListener('fetch',e=>{if(e.request.url.includes('/api/'))return;e.respondWith(fetch(e.request).catch(()=>caches.match('/')));});",
  {headers:{"content-type":"application/javascript"}});
 if(!user&&path.startsWith("/api/"))return bad("请先登录",401);
 if(path==="/api/tasks"&&req.method==="GET"){
  const rows=(await db.prepare("SELECT * FROM day_tasks WHERE user_id=? ORDER BY done,due,id DESC LIMIT 200").bind(user.id).all()).results;
  return json({ok:true,tasks:rows});}
 if(path==="/api/tasks"&&req.method==="POST"){const b=await body(req);
  const title=String(b.title||"").trim().slice(0,120);if(!title)return bad("请填任务");
  const cat=CATEGORIES.includes(b.category)?b.category:"其他综合";
  const pri=[1,2,3].includes(+b.priority)?+b.priority:2;
  const r=await db.prepare("INSERT INTO day_tasks(user_id,title,category,priority,due,done,created_at) VALUES(?,?,?,?,?,0,?)")
   .bind(user.id,title,cat,pri,String(b.due||"").slice(0,10),now()).run();
  return json({ok:true,id:r.meta.last_row_id});}
 const tm=path.match(/^\/api\/tasks\/(\d+)$/);
 if(tm){const t=await db.prepare("SELECT * FROM day_tasks WHERE id=?").bind(+tm[1]).first();
  if(!t)return bad("任务不存在",404);if(t.user_id!==user.id)return bad("只能操作自己的任务",403);
  if(req.method==="DELETE"){await db.prepare("DELETE FROM day_tasks WHERE id=?").bind(+tm[1]).run();return json({ok:true});}
  if(req.method==="PUT"){const b=await body(req);
   await db.prepare("UPDATE day_tasks SET done=? WHERE id=?").bind(b.done?1:0,+tm[1]).run();return json({ok:true,done:b.done?1:0});}}
 if(path==="/api/habits"&&req.method==="GET"){
  const rows=(await db.prepare("SELECT * FROM day_habits WHERE user_id=? ORDER BY id DESC").bind(user.id).all()).results;
  return json({ok:true,habits:rows,today:bjDate()});}
 if(path==="/api/habits"&&req.method==="POST"){const b=await body(req);
  const name=String(b.name||"").trim().slice(0,40);if(!name)return bad("请填习惯名");
  const r=await db.prepare("INSERT INTO day_habits(user_id,name,streak,total,last_done,created_at) VALUES(?,?,0,0,'',?)")
   .bind(user.id,name,now()).run();return json({ok:true,id:r.meta.last_row_id});}
 const hm=path.match(/^\/api\/habits\/(\d+)\/checkin$/);
 if(hm&&req.method==="POST"){const h=await db.prepare("SELECT * FROM day_habits WHERE id=?").bind(+hm[1]).first();
  if(!h)return bad("习惯不存在",404);if(h.user_id!==user.id)return bad("只能打卡自己的习惯",403);
  const today=bjDate();if(h.last_done===today)return bad("今天已打卡，明天再来");
  const yesterday=bjDate(now()-864e5);
  const streak=h.last_done===yesterday?h.streak+1:1;
  await db.prepare("UPDATE day_habits SET streak=?,total=total+1,last_done=? WHERE id=?").bind(streak,today,+hm[1]).run();
  return json({ok:true,streak,total:h.total+1});}
 if(path==="/api/focus"&&req.method==="POST"){const b=await body(req);
  const minutes=Math.min(600,Math.max(1,+b.minutes||25));
  await db.prepare("INSERT INTO day_focus(user_id,minutes,note,day,created_at) VALUES(?,?,?,?,?)")
   .bind(user.id,minutes,String(b.note||"").slice(0,120),bjDate(),now()).run();
  return json({ok:true,minutes});}
 if(path==="/api/notes"&&req.method==="GET"){
  const rows=(await db.prepare("SELECT * FROM day_notes WHERE user_id=? ORDER BY id DESC LIMIT 100").bind(user.id).all()).results;
  return json({ok:true,notes:rows});}
 if(path==="/api/notes"&&req.method==="POST"){const b=await body(req);
  const title=String(b.title||"").trim().slice(0,80);if(!title)return bad("请填标题");
  const r=await db.prepare("INSERT INTO day_notes(user_id,title,body,created_at) VALUES(?,?,?,?)")
   .bind(user.id,title,String(b.body||"").slice(0,5000),now()).run();return json({ok:true,id:r.meta.last_row_id});}
 if(path==="/api/summary"){const today=bjDate();
  const tasks=(await db.prepare("SELECT COUNT(*) c,SUM(done) d FROM day_tasks WHERE user_id=?").bind(user.id).first());
  const focus=(await db.prepare("SELECT COALESCE(SUM(minutes),0) m,COUNT(*) c FROM day_focus WHERE user_id=? AND day=?").bind(user.id,today).first());
  const habits=(await db.prepare("SELECT COUNT(*) c,SUM(CASE WHEN last_done=? THEN 1 ELSE 0 END) d FROM day_habits WHERE user_id=?").bind(today,user.id).first());
  return json({ok:true,today,tasks_total:tasks.c,tasks_done:tasks.d||0,focus_minutes_today:focus.m,focus_sessions_today:focus.c,
   habits_total:habits.c,habits_done_today:habits.d||0});}
 return null;}

export default { async fetch(req,env){
 const url=new URL(req.url), path=url.pathname, db=env.DB;
 try{ await ensure(db); }catch(e){ return bad("数据库未就绪："+e.message,500); }
 if(path==="/api/health") return json({ok:true,app:"衡日程 DayPilot",version:"1.0",categories:CATEGORIES,time:now()});
 if(path==="/api/register"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), email=String(b.email||"").trim().toLowerCase(), name=String(b.name||"").trim().slice(0,30), pw=String(b.password||"");
  if(!/^1[3-9]\d{9}$/.test(phone)) return bad("手机号须为1开头、第二位3-9的11位大陆手机号");
  if(pw.length<6) return bad("密码至少6位");
  if(!name) return bad("请填昵称");
  if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("邮箱格式不对");
  const exist=await db.prepare("SELECT id FROM day_users WHERE phone=? OR (email<>'' AND email=?)").bind(phone,email).first();
  if(exist) return bad("该手机号或邮箱已注册，请直接登录");
  const salt=rand(16), recovery="DP-"+rand(4)+"-"+rand(4);
  const r=await db.prepare("INSERT INTO day_users(phone,email,name,pass_hash,salt,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?)")
   .bind(phone,email,name,await sha(salt+pw),salt,await sha(recovery),now()).run();
  const uid=r.meta.last_row_id;
  return json({ok:true,token:await makeSession(db,uid),recovery_code:recovery,user:{id:uid,phone,email,name},
   note:"请截图保存恢复码，忘记密码时用它找回；短信验证码未付费开通，不假装能发。"});
 }
 if(path==="/api/login"&&req.method==="POST"){ const b=await body(req);
  const acc=String(b.account||"").trim().toLowerCase(), pw=String(b.password||"");
  const u=await db.prepare("SELECT * FROM day_users WHERE phone=? OR (email<>'' AND email=?)").bind(acc,acc).first();
  if(!u||await sha(u.salt+pw)!==u.pass_hash) return bad("账号或密码不对",401);
  return json({ok:true,token:await makeSession(db,u.id),user:pubUser(u)}); }
 if(path==="/api/reset"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), code=String(b.recovery_code||"").trim().toUpperCase(), pw=String(b.new_password||"");
  if(pw.length<6) return bad("新密码至少6位");
  const u=await db.prepare("SELECT * FROM day_users WHERE phone=?").bind(phone).first();
  if(!u||await sha(code)!==u.recovery_hash) return bad("手机号或恢复码不对",401);
  const salt=rand(16), recovery="DP-"+rand(4)+"-"+rand(4);
  await db.prepare("UPDATE day_users SET pass_hash=?,salt=?,recovery_hash=? WHERE id=?").bind(await sha(salt+pw),salt,await sha(recovery),u.id).run();
  await db.prepare("DELETE FROM day_sessions WHERE user_id=?").bind(u.id).run();
  return json({ok:true,recovery_code:recovery,note:"密码已重置，旧登录已全部退出，请保存新恢复码。"}); }
 const user=await auth(db,req);
 if(path==="/api/me"){ if(!user) return bad("未登录",401); return json({ok:true,user:pubUser(user)}); }
 if(path==="/api/change-password"&&req.method==="POST"){ if(!user) return bad("未登录",401); const b=await body(req);
  if(await sha(user.salt+String(b.old_password||""))!==user.pass_hash) return bad("旧密码不对",401);
  const pw=String(b.new_password||""); if(pw.length<6) return bad("新密码至少6位");
  const salt=rand(16);
  await db.prepare("UPDATE day_users SET pass_hash=?,salt=? WHERE id=?").bind(await sha(salt+pw),salt,user.id).run();
  return json({ok:true}); }
 const pr=await productRoute(req,url,env,user);
 if(pr) return pr;
 if(path.startsWith("/api/")) return bad("接口不存在",404);
 return new Response(PAGE,{headers:{"content-type":"text/html;charset=utf-8"}});
}};
