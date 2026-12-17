
const CATEGORIES = ["办公效率","学习教育","生活服务","商业经营","创作写作","编程开发","健康常识","游戏娱乐","福音信仰","其他综合"];
let ready=false;
async function ensure(db){ if(ready) return;
 const stmts=[
 `CREATE TABLE IF NOT EXISTS neon_users(id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT UNIQUE NOT NULL,email TEXT DEFAULT '',name TEXT NOT NULL,pass_hash TEXT NOT NULL,salt TEXT NOT NULL,recovery_hash TEXT NOT NULL,created_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS neon_sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS neon_scores(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,score INTEGER NOT NULL,level INTEGER NOT NULL,distance INTEGER NOT NULL,created_at INTEGER NOT NULL)`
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
 const row=await db.prepare(`SELECT u.* FROM neon_sessions s JOIN neon_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(await sha(t),now()).first();return row||null;}
async function makeSession(db,uid){const t=rand(40);await db.prepare("INSERT INTO neon_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await sha(t),uid,now()+30*864e5).run();return t;}
const pubUser=u=>({id:u.id,phone:u.phone,email:u.email,name:u.name});
const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>霓虹轨道 Neon Orbit</title><script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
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
<header><div class="logo">霓虹轨道 Neon Orbit</div><div class="slogan">3D太空竞速 · 躲陨石吃能量 · 成绩上榜</div>
<nav><a href="#game">开始游戏</a><a href="#board">排行榜</a><a href="#authbox">账号</a></nav></header><main>
<div id="msg"></div>
<section class="card" id="authbox"><h3>账号（手机号注册 / 邮箱也可登录）</h3>
<div class="grid"><div><input id="phone" placeholder="手机号：1开头11位，如13800000001"><input id="email" placeholder="邮箱（可选，也可登录）">
<input id="name" placeholder="昵称"><input id="pw" type="password" placeholder="密码至少6位">
<button onclick="doRegister()">注册</button><button class="alt" onclick="doLogin()">登录</button>
<button class="alt" onclick="doReset()">恢复码找回密码</button><button class="alt" onclick="doChange()">改密码</button>
<button class="alt" onclick="logout()">退出</button><div id="who" class="muted"></div></div>
<div><p>各大平台登录入口：</p><p><span class="tag">微信 待开通</span><span class="tag">QQ 待开通</span><span class="tag">抖音 待开通</span><span class="tag">GitHub 待开通</span><span class="tag">Google 待开通</span><span class="tag">Apple 待开通</span></p>
<p class="muted">短信验证码未付费开通，不假装能发；忘记密码用注册时保存的恢复码找回。平台登录需配置永久免费密钥后开通，未开通前如实标注。</p></div></div></section>
<section class="card" id="game"><h2>霓虹轨道（真3D）</h2>
 <p>玩法：← → 方向键或点屏幕左右按钮换道，躲开红色陨石，吃金色能量球加分，速度越来越快，撞上陨石结束。</p>
 <div id="hud" style="font-size:24px;font-weight:800">分数 0 · 关卡 1 · 距离 0</div>
 <div id="stage" style="width:100%;height:520px;background:#020617;border-radius:14px;overflow:hidden"></div>
 <button onclick="moveLane(-1)">◀ 左移</button><button onclick="startGame()">开始 / 重开</button><button onclick="moveLane(1)">右移 ▶</button>
 <p class="muted" id="loadnote">3D引擎加载中…（需联网加载 Three.js）</p></section>
 <section class="card" id="board"><h2>排行榜（真实玩家最高分）</h2><div id="boardbox"></div>
 <h3>我的战绩</h3><div id="mybox">登录后显示</div></section>
</main><footer>© song · 霓虹轨道 Neon Orbit 原创品牌与代码 · 综合分类，大众可用</footer>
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

let scene,camera,renderer,ship,obstacles=[],orbs=[],playing=false,lane=0,score=0,level=1,distance=0,speed=0.55,frame=0;
function init3D(){if(!window.THREE){$("loadnote").textContent="3D引擎没加载出来，请检查网络后刷新";return;}
 $("loadnote").textContent="3D引擎已就绪，点开始游戏";
 scene=new THREE.Scene();scene.fog=new THREE.Fog(0x020617,18,60);
 camera=new THREE.PerspectiveCamera(70,$("stage").clientWidth/520,0.1,200);
 camera.position.set(0,4.2,8);camera.lookAt(0,1,-10);
 renderer=new THREE.WebGLRenderer({antialias:true});
 renderer.setSize($("stage").clientWidth,520);$("stage").appendChild(renderer.domElement);
 scene.add(new THREE.AmbientLight(0x8899ff,0.9));
 const dir=new THREE.DirectionalLight(0xffffff,1.1);dir.position.set(5,10,5);scene.add(dir);
 const track=new THREE.Mesh(new THREE.PlaneGeometry(9,120),
  new THREE.MeshStandardMaterial({color:0x1e293b}));
 track.rotation.x=-Math.PI/2;track.position.z=-50;scene.add(track);
 for(const x of[-1.5,1.5]){const line=new THREE.Mesh(new THREE.PlaneGeometry(0.12,120),
  new THREE.MeshBasicMaterial({color:0xf59e0b}));
  line.rotation.x=-Math.PI/2;line.position.set(x,0.02,-50);scene.add(line);}
 for(let i=0;i<300;i++){const star=new THREE.Mesh(new THREE.SphereGeometry(0.05,6,6),
  new THREE.MeshBasicMaterial({color:0xffffff}));
  star.position.set((Math.random()-0.5)*60,Math.random()*25,-Math.random()*90);scene.add(star);}
 ship=new THREE.Group();
 const bodyM=new THREE.Mesh(new THREE.ConeGeometry(0.55,1.8,4),
  new THREE.MeshStandardMaterial({color:0x38bdf8,metalness:0.6,roughness:0.3}));
 bodyM.rotation.x=-Math.PI/2;ship.add(bodyM);
 for(const s of[-1,1]){const wing=new THREE.Mesh(new THREE.BoxGeometry(1.1,0.08,0.7),
  new THREE.MeshStandardMaterial({color:0xf59e0b}));
  wing.position.set(s*0.8,0,0.5);wing.rotation.z=s*0.25;ship.add(wing);}
 const glow=new THREE.Mesh(new THREE.SphereGeometry(0.28,12,12),
  new THREE.MeshBasicMaterial({color:0x22d3ee}));
 glow.position.set(0,0,1);ship.add(glow);
 ship.position.set(0,0.7,2);scene.add(ship);
 renderer.render(scene,camera);}
function spawn(){const l=[-3,0,3][Math.floor(Math.random()*3)];
 if(Math.random()<0.62){const rock=new THREE.Mesh(new THREE.DodecahedronGeometry(0.85),
  new THREE.MeshStandardMaterial({color:0xdc2626,roughness:0.9}));
  rock.position.set(l,0.85,-55);scene.add(rock);obstacles.push(rock);}
 else{const orb=new THREE.Mesh(new THREE.SphereGeometry(0.45,16,16),
  new THREE.MeshBasicMaterial({color:0xfacc15}));
  orb.position.set(l,0.8,-55);scene.add(orb);orbs.push(orb);}}
function moveLane(d){lane=Math.max(-1,Math.min(1,lane+d));}
document.addEventListener("keydown",e=>{if(e.key==="ArrowLeft")moveLane(-1);if(e.key==="ArrowRight")moveLane(1);});
function startGame(){if(!window.THREE)return show("3D引擎未加载，请刷新");
 for(const o of[...obstacles,...orbs])scene.remove(o);
 obstacles=[];orbs=[];lane=0;score=0;level=1;distance=0;speed=0.55;frame=0;playing=true;
 ship.position.x=0;show("出发！躲陨石，吃能量球");requestAnimationFrame(loop);}
async function gameOver(){playing=false;show(\`游戏结束！分数 \${score}，关卡 \${level}，距离 \${distance}\`);
 if(token){try{const d=await api("/api/score",{method:"POST",body:{score,level,distance}});
  show(\`成绩已保存！最高分 \${d.best}，共玩 \${d.games} 局\${d.achievements.length?"，成就："+d.achievements.join("、"):""}\`);
  loadAll();}catch(e){show(e.message);}}
 else show("登录后成绩才能保存上榜");}
function loop(){if(!playing)return;frame++;distance+=1;
 level=1+Math.floor(distance/600);speed=0.55+level*0.09;score+=1;
 if(frame%42===0)spawn();
 ship.position.x+=((lane*3)-ship.position.x)*0.18;
 ship.rotation.z=(ship.position.x-lane*3)*0.12;
 ship.position.y=0.7+Math.sin(frame*0.08)*0.08;
 for(const arr of[obstacles,orbs])for(let i=arr.length-1;i>=0;i--){const o=arr[i];
  o.position.z+=speed;o.rotation.x+=0.03;o.rotation.y+=0.02;
  if(o.position.z>7){scene.remove(o);arr.splice(i,1);continue;}
  if(Math.abs(o.position.z-2)<0.9&&Math.abs(o.position.x-ship.position.x)<1.1){
   if(arr===obstacles){renderer.render(scene,camera);gameOver();return;}
   score+=100;scene.remove(o);arr.splice(i,1);show("吃到能量球 +100");}}
 $("hud").textContent=\`分数 \${score} · 关卡 \${level} · 距离 \${distance}\`;
 renderer.render(scene,camera);requestAnimationFrame(loop);}
async function loadAll(){try{const lb=await api("/api/leaderboard");
 $("boardbox").innerHTML=lb.leaderboard.map((r,i)=>\`<p>\${i+1}. \${esc(r.name)} 最高 \${r.best} 分 · 到过第\${r.max_level}关 · \${r.games}局</p>\`).join("")||"<p class=muted>暂无成绩，第一个上榜的就是你</p>";
 if(token){const my=await api("/api/my");
  $("mybox").innerHTML=\`最高分 \${my.best} · 共 \${my.games} 局\`+
  my.scores.slice(0,5).map(s=>\`<p>\${s.score}分 · 第\${s.level}关 · 距离\${s.distance}</p>\`).join("");}
 }catch(e){show(e.message);}}
window.addEventListener("load",init3D);

refresh();
</script></body></html>`;

async function productRoute(req,url,env,user){const path=url.pathname,db=env.DB;
 if(path==="/api/leaderboard"){const rows=(await db.prepare(
  `SELECT u.name,MAX(s.score) best,MAX(s.level) max_level,COUNT(*) games FROM neon_scores s
   JOIN neon_users u ON u.id=s.user_id GROUP BY s.user_id ORDER BY best DESC LIMIT 50`).all()).results;
  return json({ok:true,leaderboard:rows});}
 if(!user&&path.startsWith("/api/"))return bad("请先登录",401);
 if(path==="/api/score"&&req.method==="POST"){const b=await body(req);
  const score=Math.floor(+b.score||0),level=Math.floor(+b.level||1),distance=Math.floor(+b.distance||0);
  if(score<0||level<1||level>99||distance<0)return bad("成绩不合法");
  if(score>distance*20+5000)return bad("成绩与距离不匹配，已拒绝（防作弊）");
  await db.prepare("INSERT INTO neon_scores(user_id,score,level,distance,created_at) VALUES(?,?,?,?,?)")
   .bind(user.id,score,level,distance,now()).run();
  const best=(await db.prepare("SELECT MAX(score) b,COUNT(*) c FROM neon_scores WHERE user_id=?").bind(user.id).first());
  const ach=[];if(best.b>=1000)ach.push("千分飞手");if(best.b>=5000)ach.push("霓虹王牌");
  if(best.c>=10)ach.push("十局老将");if(level>=5)ach.push("冲进第五关");
  return json({ok:true,best:best.b,games:best.c,achievements:ach,is_record:score>=best.b});}
 if(path==="/api/my"){const rows=(await db.prepare("SELECT * FROM neon_scores WHERE user_id=? ORDER BY id DESC LIMIT 20").bind(user.id).all()).results;
  const best=rows.reduce((m,r)=>Math.max(m,r.score),0);
  return json({ok:true,scores:rows,best,games:rows.length});}
 return null;}

export default { async fetch(req,env){
 const url=new URL(req.url), path=url.pathname, db=env.DB;
 try{ await ensure(db); }catch(e){ return bad("数据库未就绪："+e.message,500); }
 if(path==="/api/health") return json({ok:true,app:"霓虹轨道 Neon Orbit",version:"1.0",categories:CATEGORIES,time:now()});
 if(path==="/api/register"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), email=String(b.email||"").trim().toLowerCase(), name=String(b.name||"").trim().slice(0,30), pw=String(b.password||"");
  if(!/^1[3-9]\d{9}$/.test(phone)) return bad("手机号须为1开头、第二位3-9的11位大陆手机号");
  if(pw.length<6) return bad("密码至少6位");
  if(!name) return bad("请填昵称");
  if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("邮箱格式不对");
  const exist=await db.prepare("SELECT id FROM neon_users WHERE phone=? OR (email<>'' AND email=?)").bind(phone,email).first();
  if(exist) return bad("该手机号或邮箱已注册，请直接登录");
  const salt=rand(16), recovery="NO-"+rand(4)+"-"+rand(4);
  const r=await db.prepare("INSERT INTO neon_users(phone,email,name,pass_hash,salt,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?)")
   .bind(phone,email,name,await sha(salt+pw),salt,await sha(recovery),now()).run();
  const uid=r.meta.last_row_id;
  return json({ok:true,token:await makeSession(db,uid),recovery_code:recovery,user:{id:uid,phone,email,name},
   note:"请截图保存恢复码，忘记密码时用它找回；短信验证码未付费开通，不假装能发。"});
 }
 if(path==="/api/login"&&req.method==="POST"){ const b=await body(req);
  const acc=String(b.account||"").trim().toLowerCase(), pw=String(b.password||"");
  const u=await db.prepare("SELECT * FROM neon_users WHERE phone=? OR (email<>'' AND email=?)").bind(acc,acc).first();
  if(!u||await sha(u.salt+pw)!==u.pass_hash) return bad("账号或密码不对",401);
  return json({ok:true,token:await makeSession(db,u.id),user:pubUser(u)}); }
 if(path==="/api/reset"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), code=String(b.recovery_code||"").trim().toUpperCase(), pw=String(b.new_password||"");
  if(pw.length<6) return bad("新密码至少6位");
  const u=await db.prepare("SELECT * FROM neon_users WHERE phone=?").bind(phone).first();
  if(!u||await sha(code)!==u.recovery_hash) return bad("手机号或恢复码不对",401);
  const salt=rand(16), recovery="NO-"+rand(4)+"-"+rand(4);
  await db.prepare("UPDATE neon_users SET pass_hash=?,salt=?,recovery_hash=? WHERE id=?").bind(await sha(salt+pw),salt,await sha(recovery),u.id).run();
  await db.prepare("DELETE FROM neon_sessions WHERE user_id=?").bind(u.id).run();
  return json({ok:true,recovery_code:recovery,note:"密码已重置，旧登录已全部退出，请保存新恢复码。"}); }
 const user=await auth(db,req);
 if(path==="/api/me"){ if(!user) return bad("未登录",401); return json({ok:true,user:pubUser(user)}); }
 if(path==="/api/change-password"&&req.method==="POST"){ if(!user) return bad("未登录",401); const b=await body(req);
  if(await sha(user.salt+String(b.old_password||""))!==user.pass_hash) return bad("旧密码不对",401);
  const pw=String(b.new_password||""); if(pw.length<6) return bad("新密码至少6位");
  const salt=rand(16);
  await db.prepare("UPDATE neon_users SET pass_hash=?,salt=? WHERE id=?").bind(await sha(salt+pw),salt,user.id).run();
  return json({ok:true}); }
 const pr=await productRoute(req,url,env,user);
 if(pr) return pr;
 if(path.startsWith("/api/")) return bad("接口不存在",404);
 return new Response(PAGE,{headers:{"content-type":"text/html;charset=utf-8"}});
}};
