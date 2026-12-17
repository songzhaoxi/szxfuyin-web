
const CATEGORIES = ["办公效率","学习教育","生活服务","商业经营","创作写作","编程开发","健康常识","游戏娱乐","福音信仰","其他综合"];
let ready=false;
async function ensure(db){ if(ready) return;
 const stmts=[
 `CREATE TABLE IF NOT EXISTS omni_users(id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT UNIQUE NOT NULL,email TEXT DEFAULT '',name TEXT NOT NULL,pass_hash TEXT NOT NULL,salt TEXT NOT NULL,recovery_hash TEXT NOT NULL,created_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS omni_sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS omni_plugins(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,name TEXT NOT NULL,category TEXT NOT NULL,descr TEXT DEFAULT '',version TEXT DEFAULT '1.0',tool_type TEXT NOT NULL,published INTEGER DEFAULT 1,installs INTEGER DEFAULT 0,rating_sum INTEGER DEFAULT 0,rating_count INTEGER DEFAULT 0,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS omni_installs(user_id INTEGER NOT NULL,plugin_id INTEGER NOT NULL,enabled INTEGER DEFAULT 1,created_at INTEGER NOT NULL,PRIMARY KEY(user_id,plugin_id))`,
`CREATE TABLE IF NOT EXISTS omni_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,plugin_id INTEGER NOT NULL,input TEXT DEFAULT '',output TEXT DEFAULT '',created_at INTEGER NOT NULL)`
 ];
 for(const s of stmts) await db.prepare(s).run();
 const c=(await db.prepare("SELECT COUNT(*) c FROM omni_plugins WHERE user_id=0").first()).c;
 if(!c){const seeds=[["全能计算器","办公效率","calculator","四则运算括号百分比"],["BMI健康指数","健康常识","bmi","身高体重算BMI"],
 ["房贷月供计算","生活服务","loan","本金利率年限算月供"],["单位换算","生活服务","unit","公里/公斤/温度/米换算"],
 ["重要日倒计时","生活服务","countdown","生日纪念日还有几天"],["文本统计","创作写作","textstats","字数汉字词段统计"],
 ["强密码生成","编程开发","password","生成高强度密码"],["北京时间","办公效率","datetime","当前北京时间"]];
 for(const[n,cat,t,d]of seeds)await db.prepare("INSERT INTO omni_plugins(user_id,name,category,descr,tool_type,published,created_at) VALUES(0,?,?,?,?,1,?)").bind(n,cat,d,t,now()).run();}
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
 const row=await db.prepare(`SELECT u.* FROM omni_sessions s JOIN omni_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(await sha(t),now()).first();return row||null;}
async function makeSession(db,uid){const t=rand(40);await db.prepare("INSERT INTO omni_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await sha(t),uid,now()+30*864e5).run();return t;}
const pubUser=u=>({id:u.id,phone:u.phone,email:u.email,name:u.name});
const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>万枢插件舱 OmniDock</title>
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
<header><div class="logo">万枢插件舱 OmniDock</div><div class="slogan">插件市场 · 安装即用 · 自己也能发布插件</div>
<nav><a href="#market">插件市场</a><a href="#publish">发布插件</a><a href="#mine">我的插件舱</a><a href="#authbox">账号</a></nav></header><main>
<div id="msg"></div>
<section class="card" id="authbox"><h3>账号（手机号注册 / 邮箱也可登录）</h3>
<div class="grid"><div><input id="phone" placeholder="手机号：1开头11位，如13800000001"><input id="email" placeholder="邮箱（可选，也可登录）">
<input id="name" placeholder="昵称"><input id="pw" type="password" placeholder="密码至少6位">
<button onclick="doRegister()">注册</button><button class="alt" onclick="doLogin()">登录</button>
<button class="alt" onclick="doReset()">恢复码找回密码</button><button class="alt" onclick="doChange()">改密码</button>
<button class="alt" onclick="logout()">退出</button><div id="who" class="muted"></div></div>
<div><p>各大平台登录入口：</p><p><span class="tag">微信 待开通</span><span class="tag">QQ 待开通</span><span class="tag">抖音 待开通</span><span class="tag">GitHub 待开通</span><span class="tag">Google 待开通</span><span class="tag">Apple 待开通</span></p>
<p class="muted">短信验证码未付费开通，不假装能发；忘记密码用注册时保存的恢复码找回。平台登录需配置永久免费密钥后开通，未开通前如实标注。</p></div></div></section>
<section id="market"><h2>插件市场（官方内置插件打开就能装能用）</h2>
 <div class="grid"><input id="q" placeholder="搜索插件"><button onclick="loadAll()">搜索</button></div>
 <div class="grid" id="plugins"></div></section>
 <section class="card" id="publish"><h2>发布我的插件</h2>
 <input id="pname" placeholder="插件名"><select id="pcat"></select><select id="ptool"></select>
 <input id="pdesc" placeholder="一句话说明"><label><input type="checkbox" id="ppub" checked style="width:auto"> 公开到市场</label>
 <button onclick="publish()">发布</button></section>
 <section id="mine"><h2>我的插件舱</h2><div id="mybox" class="grid"></div></section>
</main><footer>© song · 万枢插件舱 OmniDock 原创品牌与代码 · 综合分类，大众可用</footer>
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

async function loadAll(){try{const t=await api("/api/tools");
 $("pcat").innerHTML=t.categories.map(c=>\`<option>\${c}</option>\`).join("");
 $("ptool").innerHTML=Object.entries(t.tools).map(([k,v])=>\`<option value="\${k}">\${v}</option>\`).join("");
 const d=await api("/api/market?q="+encodeURIComponent($("q").value||""));
 $("plugins").innerHTML=d.plugins.map(p=>\`<div class="card"><span class="tag">\${esc(p.category)}</span><span class="tag">\${p.user_id===0?"官方内置":"用户发布"}</span>
 <h3>\${esc(p.name)} <span class="muted">v\${esc(p.version)}</span></h3><p>\${esc(p.descr)}</p>
 <p class="muted">安装 \${p.installs} · 评分 \${p.rating}</p>
 <input id="in\${p.id}" placeholder="运行输入，如 128*36+9"><button onclick="install(\${p.id})">安装</button>
 <button class="alt" onclick="run(\${p.id})">运行</button><button class="alt" onclick="rate(\${p.id})">评分</button></div>\`).join("")||"<p>暂无插件</p>";
 if(token){const my=await api("/api/my");
  $("mybox").innerHTML=my.installed.map(p=>\`<div class="card"><h3>\${esc(p.name)}</h3><p class="muted">\${p.enabled?"已启用":"已停用"}</p>
   <button class="alt" onclick="toggle(\${p.id})">\${p.enabled?"停用":"启用"}</button></div>\`).join("")+
   my.mine.map(p=>\`<div class="card"><h3>我发布的：\${esc(p.name)}</h3><p class="muted">安装 \${p.installs}</p></div>\`).join("")+
   \`<div class="card"><h3>运行记录</h3><p>共运行 \${my.run_count} 次（已保存）</p></div>\`;}
 }catch(e){show(e.message);}}
async function publish(){try{await api("/api/plugins",{method:"POST",body:{name:$("pname").value,category:$("pcat").value,tool_type:$("ptool").value,descr:$("pdesc").value,published:$("ppub").checked}});show("发布成功");loadAll();}catch(e){show(e.message);}}
async function install(id){try{const d=await api(\`/api/plugins/\${id}/install\`,{method:"POST",body:{}});show(d.note);loadAll();}catch(e){show(e.message);}}
async function run(id){try{const d=await api(\`/api/plugins/\${id}/run\`,{method:"POST",body:{input:$("in"+id).value}});show(d.output);}catch(e){show(e.message);}}
async function rate(id){const s=prompt("评分1-5");if(!s)return;try{await api(\`/api/plugins/\${id}/rate\`,{method:"POST",body:{score:+s}});show("已评分");loadAll();}catch(e){show(e.message);}}
async function toggle(id){try{await api(\`/api/plugins/\${id}/toggle\`,{method:"POST",body:{}});loadAll();}catch(e){show(e.message);}}

refresh();
</script></body></html>`;

const TOOL_TYPES={calculator:"计算器（输入如 128*36+9）",bmi:"BMI（输入 身高cm 体重kg）",loan:"房贷月供（输入 本金 年利率% 年数）",
 unit:"单位换算（输入 10 km / 5 kg / 30 c / 2 m）",countdown:"倒计时（输入 2027-01-01）",textstats:"文本统计（输入任意文字）",
 password:"强密码生成（输入位数）",datetime:"北京时间"};
function calc(expr){const s=String(expr).replace(/\s+/g,"");if(!/^[0-9+\-*/().%]+$/.test(s)||s.length>120)throw new Error("表达式不合法");
 let i=0;const peek=()=>s[i];
 function num(){const m=/^\d*\.?\d+/.exec(s.slice(i));if(!m)throw new Error("数字不合法");i+=m[0].length;return parseFloat(m[0]);}
 function factor(){if(peek()==="-"){i++;return -factor();}if(peek()==="+"){i++;return factor();}
  if(peek()==="("){i++;const v=exprFn();if(peek()!==")")throw new Error("括号不配对");i++;return v;}return num();}
 function term(){let v=factor();while(peek()==="*"||peek()==="/"||peek()==="%"){const op=s[i++];const r=factor();v=op==="*"?v*r:op==="/"?v/r:v%r;}return v;}
 function exprFn(){let v=term();while(peek()==="+"||peek()==="-"){const op=s[i++];const r=term();v=op==="+"?v+r:v-r;}return v;}
 const v=exprFn();if(i!==s.length||!isFinite(v))throw new Error("计算失败");return v;}
function runTool(type,input){const s=String(input||"").trim();
 if(type==="calculator")return s+" = "+calc(s);
 if(type==="datetime")return "北京时间 "+new Date(now()+8*3600e3).toISOString().replace("T"," ").slice(0,19);
 if(type==="textstats")return `共 ${s.length} 字符，${(s.match(/[\u4e00-\u9fff]/g)||[]).length} 个汉字，${s.split(/\s+/).filter(Boolean).length} 个词段`;
 if(type==="password"){const n=Math.min(64,Math.max(8,parseInt(s)||16));return "强密码："+rand(n)+rand(4).toLowerCase();}
 if(type==="bmi"){const[h,w]=s.split(/\s+/).map(Number);if(!h||!w)throw new Error("请输入 身高cm 体重kg，如 170 65");
  const bmi=w/((h/100)**2);return `BMI=${bmi.toFixed(1)}（${bmi<18.5?"偏瘦":bmi<24?"正常":bmi<28?"超重":"肥胖"}，仅供参考）`;}
 if(type==="loan"){const[p,r,y]=s.split(/\s+/).map(Number);if(!p||!y)throw new Error("请输入 本金 年利率% 年数，如 500000 3.5 20");
  const m=r/100/12,n=y*12,pay=m? p*m/(1-(1+m)**-n):p/n;return `月供约 ${pay.toFixed(2)} 元，总利息约 ${(pay*n-p).toFixed(2)} 元`;}
 if(type==="unit"){const m=s.match(/^([\d.]+)\s*(km|kg|c|m)$/i);if(!m)throw new Error("请输入如 10 km、5 kg、30 c、2 m");
  const v=parseFloat(m[1]),u=m[2].toLowerCase();
  return u==="km"?`${v} 公里 = ${(v*0.621371).toFixed(3)} 英里`:u==="kg"?`${v} 公斤 = ${(v*2.20462).toFixed(3)} 磅`:
   u==="c"?`${v}℃ = ${(v*9/5+32).toFixed(1)}℉`:`${v} 米 = ${(v*3.28084).toFixed(3)} 英尺`;}
 if(type==="countdown"){if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw new Error("请输入日期如 2027-01-01");
  const days=Math.round((Date.parse(s+"T00:00:00Z")-Date.parse(bjDate()+"T00:00:00Z"))/864e5);
  return days>0?`距 ${s} 还有 ${days} 天`:days===0?"就是今天！":`${s} 已过去 ${-days} 天`;}
 throw new Error("未知工具类型");}
async function productRoute(req,url,env,user){const path=url.pathname,db=env.DB;
 if(path==="/api/tools")return json({ok:true,tools:TOOL_TYPES,categories:CATEGORIES});
 if(path==="/api/market"){const q=(url.searchParams.get("q")||"").trim(),cat=url.searchParams.get("category")||"";
  let rows=(await db.prepare("SELECT * FROM omni_plugins WHERE published=1 ORDER BY installs DESC,id DESC LIMIT 100").all()).results;
  if(q)rows=rows.filter(r=>(r.name+r.descr).includes(q)); if(cat)rows=rows.filter(r=>r.category===cat);
  return json({ok:true,plugins:rows.map(r=>({...r,rating:r.rating_count?(r.rating_sum/r.rating_count).toFixed(1):"暂无"}))});}
 if(!user&&path.startsWith("/api/"))return bad("请先登录",401);
 if(path==="/api/plugins"&&req.method==="POST"){const b=await body(req);
  const name=String(b.name||"").trim().slice(0,40);if(!name)return bad("请填插件名");
  if(!TOOL_TYPES[b.tool_type])return bad("工具类型不合法");
  const cat=CATEGORIES.includes(b.category)?b.category:"其他综合";
  const r=await db.prepare("INSERT INTO omni_plugins(user_id,name,category,descr,version,tool_type,published,created_at) VALUES(?,?,?,?,?,?,?,?)")
   .bind(user.id,name,cat,String(b.descr||"").slice(0,300),String(b.version||"1.0").slice(0,20),b.tool_type,b.published?1:0,now()).run();
  return json({ok:true,id:r.meta.last_row_id});}
 if(path==="/api/my"){const mine=(await db.prepare("SELECT * FROM omni_plugins WHERE user_id=? ORDER BY id DESC").bind(user.id).all()).results;
  const inst=(await db.prepare(`SELECT p.*,i.enabled FROM omni_installs i JOIN omni_plugins p ON p.id=i.plugin_id WHERE i.user_id=?`).bind(user.id).all()).results;
  const runs=(await db.prepare("SELECT COUNT(*) c FROM omni_runs WHERE user_id=?").bind(user.id).first()).c;
  return json({ok:true,mine,installed:inst,run_count:runs});}
 const m=path.match(/^\/api\/plugins\/(\d+)\/(install|run|rate|toggle)$/);
 if(m&&req.method==="POST"){const id=+m[1],act=m[2],b=await body(req);
  const p=await db.prepare("SELECT * FROM omni_plugins WHERE id=?").bind(id).first();
  if(!p||(!p.published&&p.user_id!==user.id))return bad("插件不存在或未公开",404);
  if(act==="install"){const ex=await db.prepare("SELECT * FROM omni_installs WHERE user_id=? AND plugin_id=?").bind(user.id,id).first();
   if(ex)return bad("已安装");
   await db.prepare("INSERT INTO omni_installs(user_id,plugin_id,enabled,created_at) VALUES(?,?,1,?)").bind(user.id,id,now()).run();
   await db.prepare("UPDATE omni_plugins SET installs=installs+1 WHERE id=?").bind(id).run();
   return json({ok:true,note:"已安装到我的插件舱"});}
  if(act==="toggle"){const ex=await db.prepare("SELECT * FROM omni_installs WHERE user_id=? AND plugin_id=?").bind(user.id,id).first();
   if(!ex)return bad("还没安装");const en=ex.enabled?0:1;
   await db.prepare("UPDATE omni_installs SET enabled=? WHERE user_id=? AND plugin_id=?").bind(en,user.id,id).run();
   return json({ok:true,enabled:en});}
  if(act==="rate"){const s=+b.score;if(!(s>=1&&s<=5))return bad("评分1-5分");
   await db.prepare("UPDATE omni_plugins SET rating_sum=rating_sum+?,rating_count=rating_count+1 WHERE id=?").bind(s,id).run();
   return json({ok:true});}
  if(act==="run"){const ex=await db.prepare("SELECT * FROM omni_installs WHERE user_id=? AND plugin_id=?").bind(user.id,id).first();
   if(p.user_id!==user.id&&!ex)return bad("请先安装再运行",403);
   if(ex&&!ex.enabled)return bad("插件已停用，先启用",403);
   let out;try{out=runTool(p.tool_type,b.input);}catch(e){return bad(e.message);}
   await db.prepare("INSERT INTO omni_runs(user_id,plugin_id,input,output,created_at) VALUES(?,?,?,?,?)")
    .bind(user.id,id,String(b.input||"").slice(0,500),out,now()).run();
   return json({ok:true,output:out});}}
 const del=path.match(/^\/api\/plugins\/(\d+)$/);
 if(del&&req.method==="DELETE"){const p=await db.prepare("SELECT * FROM omni_plugins WHERE id=?").bind(+del[1]).first();
  if(!p)return bad("不存在",404); if(p.user_id!==user.id)return bad("只能删自己的插件",403);
  await db.prepare("DELETE FROM omni_plugins WHERE id=?").bind(+del[1]).run();
  await db.prepare("DELETE FROM omni_installs WHERE plugin_id=?").bind(+del[1]).run();
  return json({ok:true});}
 return null;}

export default { async fetch(req,env){
 const url=new URL(req.url), path=url.pathname, db=env.DB;
 try{ await ensure(db); }catch(e){ return bad("数据库未就绪："+e.message,500); }
 if(path==="/api/health") return json({ok:true,app:"万枢插件舱 OmniDock",version:"1.0",categories:CATEGORIES,time:now()});
 if(path==="/api/register"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), email=String(b.email||"").trim().toLowerCase(), name=String(b.name||"").trim().slice(0,30), pw=String(b.password||"");
  if(!/^1[3-9]\d{9}$/.test(phone)) return bad("手机号须为1开头、第二位3-9的11位大陆手机号");
  if(pw.length<6) return bad("密码至少6位");
  if(!name) return bad("请填昵称");
  if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("邮箱格式不对");
  const exist=await db.prepare("SELECT id FROM omni_users WHERE phone=? OR (email<>'' AND email=?)").bind(phone,email).first();
  if(exist) return bad("该手机号或邮箱已注册，请直接登录");
  const salt=rand(16), recovery="OD-"+rand(4)+"-"+rand(4);
  const r=await db.prepare("INSERT INTO omni_users(phone,email,name,pass_hash,salt,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?)")
   .bind(phone,email,name,await sha(salt+pw),salt,await sha(recovery),now()).run();
  const uid=r.meta.last_row_id;
  return json({ok:true,token:await makeSession(db,uid),recovery_code:recovery,user:{id:uid,phone,email,name},
   note:"请截图保存恢复码，忘记密码时用它找回；短信验证码未付费开通，不假装能发。"});
 }
 if(path==="/api/login"&&req.method==="POST"){ const b=await body(req);
  const acc=String(b.account||"").trim().toLowerCase(), pw=String(b.password||"");
  const u=await db.prepare("SELECT * FROM omni_users WHERE phone=? OR (email<>'' AND email=?)").bind(acc,acc).first();
  if(!u||await sha(u.salt+pw)!==u.pass_hash) return bad("账号或密码不对",401);
  return json({ok:true,token:await makeSession(db,u.id),user:pubUser(u)}); }
 if(path==="/api/reset"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), code=String(b.recovery_code||"").trim().toUpperCase(), pw=String(b.new_password||"");
  if(pw.length<6) return bad("新密码至少6位");
  const u=await db.prepare("SELECT * FROM omni_users WHERE phone=?").bind(phone).first();
  if(!u||await sha(code)!==u.recovery_hash) return bad("手机号或恢复码不对",401);
  const salt=rand(16), recovery="OD-"+rand(4)+"-"+rand(4);
  await db.prepare("UPDATE omni_users SET pass_hash=?,salt=?,recovery_hash=? WHERE id=?").bind(await sha(salt+pw),salt,await sha(recovery),u.id).run();
  await db.prepare("DELETE FROM omni_sessions WHERE user_id=?").bind(u.id).run();
  return json({ok:true,recovery_code:recovery,note:"密码已重置，旧登录已全部退出，请保存新恢复码。"}); }
 const user=await auth(db,req);
 if(path==="/api/me"){ if(!user) return bad("未登录",401); return json({ok:true,user:pubUser(user)}); }
 if(path==="/api/change-password"&&req.method==="POST"){ if(!user) return bad("未登录",401); const b=await body(req);
  if(await sha(user.salt+String(b.old_password||""))!==user.pass_hash) return bad("旧密码不对",401);
  const pw=String(b.new_password||""); if(pw.length<6) return bad("新密码至少6位");
  const salt=rand(16);
  await db.prepare("UPDATE omni_users SET pass_hash=?,salt=? WHERE id=?").bind(await sha(salt+pw),salt,user.id).run();
  return json({ok:true}); }
 const pr=await productRoute(req,url,env,user);
 if(pr) return pr;
 if(path.startsWith("/api/")) return bad("接口不存在",404);
 return new Response(PAGE,{headers:{"content-type":"text/html;charset=utf-8"}});
}};
