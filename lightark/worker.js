
const CATEGORIES = ["办公效率","学习教育","生活服务","商业经营","创作写作","编程开发","健康常识","游戏娱乐","福音信仰","其他综合"];
let ready=false;
async function ensure(db){ if(ready) return;
 const stmts=[
 `CREATE TABLE IF NOT EXISTS ark_users(id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT UNIQUE NOT NULL,email TEXT DEFAULT '',name TEXT NOT NULL,pass_hash TEXT NOT NULL,salt TEXT NOT NULL,recovery_hash TEXT NOT NULL,created_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS ark_sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS ark_records(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,mini_key TEXT NOT NULL,title TEXT NOT NULL,amount REAL DEFAULT 0,note TEXT DEFAULT '',done INTEGER DEFAULT 0,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS ark_favs(user_id INTEGER NOT NULL,mini_key TEXT NOT NULL,PRIMARY KEY(user_id,mini_key))`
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
 const row=await db.prepare(`SELECT u.* FROM ark_sessions s JOIN ark_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(await sha(t),now()).first();return row||null;}
async function makeSession(db,uid){const t=rand(40);await db.prepare("INSERT INTO ark_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await sha(t),uid,now()+30*864e5).run();return t;}
const pubUser=u=>({id:u.id,phone:u.phone,email:u.email,name:u.name});
const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>轻舟百宝箱 LightArk</title>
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
<header><div class="logo">轻舟百宝箱 LightArk</div><div class="slogan">小程序百宝箱 · 点开就用 · 数据云端保存</div>
<nav><a href="#minis">全部小程序</a><a href="#panel">正在使用</a><a href="#authbox">账号</a></nav></header><main>
<div id="msg"></div>
<section class="card" id="authbox"><h3>账号（手机号注册 / 邮箱也可登录）</h3>
<div class="grid"><div><input id="phone" placeholder="手机号：1开头11位，如13800000001"><input id="email" placeholder="邮箱（可选，也可登录）">
<input id="name" placeholder="昵称"><input id="pw" type="password" placeholder="密码至少6位">
<button onclick="doRegister()">注册</button><button class="alt" onclick="doLogin()">登录</button>
<button class="alt" onclick="doReset()">恢复码找回密码</button><button class="alt" onclick="doChange()">改密码</button>
<button class="alt" onclick="logout()">退出</button><div id="who" class="muted"></div></div>
<div><p>各大平台登录入口：</p><p><span class="tag">微信 待开通</span><span class="tag">QQ 待开通</span><span class="tag">抖音 待开通</span><span class="tag">GitHub 待开通</span><span class="tag">Google 待开通</span><span class="tag">Apple 待开通</span></p>
<p class="muted">短信验证码未付费开通，不假装能发；忘记密码用注册时保存的恢复码找回。平台登录需配置永久免费密钥后开通，未开通前如实标注。</p></div></div></section>
<section id="minis"><h2>全部小程序（10个，点开真用）</h2><div class="grid" id="grid"></div></section>
 <section class="card" id="panel"><h2 id="ptitle">先点上面一个小程序</h2>
 <div id="summary" class="muted"></div>
 <input id="rtitle" placeholder="内容，如：午饭 / 背单词 / 喝水一杯">
 <input id="ramount" type="number" placeholder="金额/数量/分钟（没有可不填）">
 <button onclick="addRec()">记一笔</button><div id="records"></div></section>
</main><footer>© song · 轻舟百宝箱 LightArk 原创品牌与代码 · 综合分类，大众可用</footer>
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

let cur="";
async function loadAll(){try{const d=await api("/api/minis");
 $("grid").innerHTML=d.minis.map(m=>\`<div class="card"><span class="tag">\${esc(m.cat)}</span><h3>\${esc(m.name)}</h3>
 <p>\${esc(m.desc)}</p><p class="muted">我记了 \${m.my_count} 条</p>
 <button onclick="openMini('\${m.key}','\${esc(m.name)}')">打开</button>
 <button class="alt" onclick="fav('\${m.key}')">\${m.fav?"★ 已收藏":"☆ 收藏"}</button></div>\`).join("");
 if(cur)openMini(cur,$("ptitle").textContent.replace("正在使用：",""));
 }catch(e){show(e.message);}}
async function openMini(key,name){cur=key;$("ptitle").textContent="正在使用："+name;
 if(!token){show("请先注册/登录，记录会保存在你的账号里");return;}
 try{const d=await api(\`/api/minis/\${key}/records\`);
 $("summary").textContent=\`共 \${d.summary.count} 条 · 合计 \${d.summary.sum} · 已完成 \${d.summary.done} · 今天 \${d.summary.today} 条\`;
 $("records").innerHTML=d.records.map(r=>\`<div class="card"><b>\${r.done?"✅":"⬜"} \${esc(r.title)}</b>
 \${r.amount?\` <span class="tag">\${r.amount}</span>\`:""} <span class="muted">\${new Date(r.created_at).toLocaleString()}</span>
 <button class="alt" onclick="toggleRec(\${r.id},\${r.done?0:1})">\${r.done?"取消完成":"完成"}</button>
 <button class="alt" onclick="delRec(\${r.id})">删除</button></div>\`).join("")||"<p class=muted>还没有记录，记第一笔吧</p>";
 }catch(e){show(e.message);}}
async function addRec(){if(!cur)return show("先点一个小程序");
 try{await api(\`/api/minis/\${cur}/records\`,{method:"POST",body:{title:$("rtitle").value,amount:+$("ramount").value||0}});
 $("rtitle").value="";$("ramount").value="";show("已保存");loadAll();}catch(e){show(e.message);}}
async function fav(key){try{await api(\`/api/minis/\${key}/fav\`,{method:"POST",body:{}});loadAll();}catch(e){show(e.message);}}
async function toggleRec(id,done){try{await api(\`/api/records/\${id}\`,{method:"PUT",body:{done}});loadAll();}catch(e){show(e.message);}}
async function delRec(id){try{await api(\`/api/records/\${id}\`,{method:"DELETE"});loadAll();}catch(e){show(e.message);}}

refresh();
</script></body></html>`;

const MINIS=[
 {key:"ledger",name:"记账本",cat:"生活服务",desc:"收入支出随手记，自动汇总",amount:true},
 {key:"todo",name:"待办清单",cat:"办公效率",desc:"事情记下来，做完打勾",done:true},
 {key:"habit",name:"习惯打卡",cat:"健康常识",desc:"每天打卡，坚持看得见",done:true},
 {key:"water",name:"喝水记录",cat:"健康常识",desc:"每杯水记一笔",amount:true},
 {key:"memo",name:"备忘录",cat:"办公效率",desc:"重要事写下来不忘"},
 {key:"wish",name:"心愿清单",cat:"生活服务",desc:"想买想做的先记下",amount:true},
 {key:"study",name:"学习打卡",cat:"学习教育",desc:"每天学一点，记录分钟",amount:true},
 {key:"prayer",name:"感恩记录",cat:"福音信仰",desc:"每天记一件感恩的事"},
 {key:"shop",name:"购物清单",cat:"生活服务",desc:"买什么列清楚",done:true},
 {key:"fitness",name:"运动记录",cat:"健康常识",desc:"运动项目与分钟",amount:true}];
async function productRoute(req,url,env,user){const path=url.pathname,db=env.DB;
 if(path==="/api/minis"){let favs=[],counts={};
  if(user){favs=(await db.prepare("SELECT mini_key FROM ark_favs WHERE user_id=?").bind(user.id).all()).results.map(r=>r.mini_key);
   for(const r of (await db.prepare("SELECT mini_key,COUNT(*) c FROM ark_records WHERE user_id=? GROUP BY mini_key").bind(user.id).all()).results)counts[r.mini_key]=r.c;}
  return json({ok:true,minis:MINIS.map(m=>({...m,fav:favs.includes(m.key),my_count:counts[m.key]||0}))});}
 if(!user&&path.startsWith("/api/"))return bad("请先登录",401);
 const fm=path.match(/^\/api\/minis\/(\w+)\/fav$/);
 if(fm&&req.method==="POST"){if(!MINIS.some(m=>m.key===fm[1]))return bad("小程序不存在",404);
  const ex=await db.prepare("SELECT * FROM ark_favs WHERE user_id=? AND mini_key=?").bind(user.id,fm[1]).first();
  if(ex){await db.prepare("DELETE FROM ark_favs WHERE user_id=? AND mini_key=?").bind(user.id,fm[1]).run();return json({ok:true,fav:false});}
  await db.prepare("INSERT INTO ark_favs(user_id,mini_key) VALUES(?,?)").bind(user.id,fm[1]).run();return json({ok:true,fav:true});}
 const rm=path.match(/^\/api\/minis\/(\w+)\/records$/);
 if(rm){const mini=MINIS.find(m=>m.key===rm[1]);if(!mini)return bad("小程序不存在",404);
  if(req.method==="GET"){const rows=(await db.prepare("SELECT * FROM ark_records WHERE user_id=? AND mini_key=? ORDER BY id DESC LIMIT 200").bind(user.id,rm[1]).all()).results;
   const sum=rows.reduce((s,r)=>s+(r.amount||0),0),done=rows.filter(r=>r.done).length;
   const today=bjDate(),todayCount=rows.filter(r=>bjDate(r.created_at)===today).length;
   return json({ok:true,mini,records:rows,summary:{count:rows.length,sum:Math.round(sum*100)/100,done,today:todayCount}});}
  if(req.method==="POST"){const b=await body(req);const title=String(b.title||"").trim().slice(0,120);
   if(!title)return bad("请填内容");
   const amount=Number(b.amount)||0;
   const r=await db.prepare("INSERT INTO ark_records(user_id,mini_key,title,amount,note,done,created_at) VALUES(?,?,?,?,?,0,?)")
    .bind(user.id,rm[1],title,amount,String(b.note||"").slice(0,300),now()).run();
   return json({ok:true,id:r.meta.last_row_id});}}
 const dm=path.match(/^\/api\/records\/(\d+)$/);
 if(dm){const rec=await db.prepare("SELECT * FROM ark_records WHERE id=?").bind(+dm[1]).first();
  if(!rec)return bad("记录不存在",404); if(rec.user_id!==user.id)return bad("只能操作自己的记录",403);
  if(req.method==="DELETE"){await db.prepare("DELETE FROM ark_records WHERE id=?").bind(+dm[1]).run();return json({ok:true});}
  if(req.method==="PUT"){const b=await body(req);
   await db.prepare("UPDATE ark_records SET done=? WHERE id=?").bind(b.done?1:0,+dm[1]).run();return json({ok:true,done:b.done?1:0});}}
 if(path==="/api/overview"){const rows=(await db.prepare("SELECT mini_key,COUNT(*) c,COALESCE(SUM(amount),0) s FROM ark_records WHERE user_id=? GROUP BY mini_key").bind(user.id).all()).results;
  return json({ok:true,overview:rows,total:rows.reduce((s,r)=>s+r.c,0)});}
 return null;}

export default { async fetch(req,env){
 const url=new URL(req.url), path=url.pathname, db=env.DB;
 try{ await ensure(db); }catch(e){ return bad("数据库未就绪："+e.message,500); }
 if(path==="/api/health") return json({ok:true,app:"轻舟百宝箱 LightArk",version:"1.0",categories:CATEGORIES,time:now()});
 if(path==="/api/register"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), email=String(b.email||"").trim().toLowerCase(), name=String(b.name||"").trim().slice(0,30), pw=String(b.password||"");
  if(!/^1[3-9]\d{9}$/.test(phone)) return bad("手机号须为1开头、第二位3-9的11位大陆手机号");
  if(pw.length<6) return bad("密码至少6位");
  if(!name) return bad("请填昵称");
  if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("邮箱格式不对");
  const exist=await db.prepare("SELECT id FROM ark_users WHERE phone=? OR (email<>'' AND email=?)").bind(phone,email).first();
  if(exist) return bad("该手机号或邮箱已注册，请直接登录");
  const salt=rand(16), recovery="LA-"+rand(4)+"-"+rand(4);
  const r=await db.prepare("INSERT INTO ark_users(phone,email,name,pass_hash,salt,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?)")
   .bind(phone,email,name,await sha(salt+pw),salt,await sha(recovery),now()).run();
  const uid=r.meta.last_row_id;
  return json({ok:true,token:await makeSession(db,uid),recovery_code:recovery,user:{id:uid,phone,email,name},
   note:"请截图保存恢复码，忘记密码时用它找回；短信验证码未付费开通，不假装能发。"});
 }
 if(path==="/api/login"&&req.method==="POST"){ const b=await body(req);
  const acc=String(b.account||"").trim().toLowerCase(), pw=String(b.password||"");
  const u=await db.prepare("SELECT * FROM ark_users WHERE phone=? OR (email<>'' AND email=?)").bind(acc,acc).first();
  if(!u||await sha(u.salt+pw)!==u.pass_hash) return bad("账号或密码不对",401);
  return json({ok:true,token:await makeSession(db,u.id),user:pubUser(u)}); }
 if(path==="/api/reset"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), code=String(b.recovery_code||"").trim().toUpperCase(), pw=String(b.new_password||"");
  if(pw.length<6) return bad("新密码至少6位");
  const u=await db.prepare("SELECT * FROM ark_users WHERE phone=?").bind(phone).first();
  if(!u||await sha(code)!==u.recovery_hash) return bad("手机号或恢复码不对",401);
  const salt=rand(16), recovery="LA-"+rand(4)+"-"+rand(4);
  await db.prepare("UPDATE ark_users SET pass_hash=?,salt=?,recovery_hash=? WHERE id=?").bind(await sha(salt+pw),salt,await sha(recovery),u.id).run();
  await db.prepare("DELETE FROM ark_sessions WHERE user_id=?").bind(u.id).run();
  return json({ok:true,recovery_code:recovery,note:"密码已重置，旧登录已全部退出，请保存新恢复码。"}); }
 const user=await auth(db,req);
 if(path==="/api/me"){ if(!user) return bad("未登录",401); return json({ok:true,user:pubUser(user)}); }
 if(path==="/api/change-password"&&req.method==="POST"){ if(!user) return bad("未登录",401); const b=await body(req);
  if(await sha(user.salt+String(b.old_password||""))!==user.pass_hash) return bad("旧密码不对",401);
  const pw=String(b.new_password||""); if(pw.length<6) return bad("新密码至少6位");
  const salt=rand(16);
  await db.prepare("UPDATE ark_users SET pass_hash=?,salt=? WHERE id=?").bind(await sha(salt+pw),salt,user.id).run();
  return json({ok:true}); }
 const pr=await productRoute(req,url,env,user);
 if(pr) return pr;
 if(path.startsWith("/api/")) return bad("接口不存在",404);
 return new Response(PAGE,{headers:{"content-type":"text/html;charset=utf-8"}});
}};
