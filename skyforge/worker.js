
const CATEGORIES = ["办公效率","学习教育","生活服务","商业经营","创作写作","编程开发","健康常识","游戏娱乐","福音信仰","其他综合"];
let ready=false;
async function ensure(db){ if(ready) return;
 const stmts=[
 `CREATE TABLE IF NOT EXISTS sky_users(id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT UNIQUE NOT NULL,email TEXT DEFAULT '',name TEXT NOT NULL,pass_hash TEXT NOT NULL,salt TEXT NOT NULL,recovery_hash TEXT NOT NULL,created_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS sky_sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires_at INTEGER NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS sky_heroes(user_id INTEGER PRIMARY KEY,name TEXT NOT NULL,class TEXT NOT NULL,level INTEGER DEFAULT 1,xp INTEGER DEFAULT 0,hp INTEGER NOT NULL,maxhp INTEGER NOT NULL,atk INTEGER NOT NULL,def INTEGER NOT NULL,gold INTEGER DEFAULT 100,wins INTEGER DEFAULT 0,losses INTEGER DEFAULT 0,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS sky_battles(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,monster TEXT,result TEXT,log TEXT,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS sky_inventory(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,item TEXT,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS sky_quests(user_id INTEGER NOT NULL,quest_key TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(user_id,quest_key))`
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
 const row=await db.prepare(`SELECT u.* FROM sky_sessions s JOIN sky_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(await sha(t),now()).first();return row||null;}
async function makeSession(db,uid){const t=rand(40);await db.prepare("INSERT INTO sky_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await sha(t),uid,now()+30*864e5).run();return t;}
const pubUser=u=>({id:u.id,phone:u.phone,email:u.email,name:u.name});
const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>苍穹远征 SkyForge Saga</title>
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
<header><div class="logo">苍穹远征 SkyForge Saga</div><div class="slogan">大型冒险游戏 · 六大区域 · 角色成长云端保存</div>
<nav><a href="#hero">我的角色</a><a href="#map">世界地图</a><a href="#shop">商店任务</a><a href="#board">排行榜</a><a href="#authbox">账号</a></nav></header><main>
<div id="msg"></div>
<section class="card" id="authbox"><h3>账号（手机号注册 / 邮箱也可登录）</h3>
<div class="grid"><div><input id="phone" placeholder="手机号：1开头11位，如13800000001"><input id="email" placeholder="邮箱（可选，也可登录）">
<input id="name" placeholder="昵称"><input id="pw" type="password" placeholder="密码至少6位">
<button onclick="doRegister()">注册</button><button class="alt" onclick="doLogin()">登录</button>
<button class="alt" onclick="doReset()">恢复码找回密码</button><button class="alt" onclick="doChange()">改密码</button>
<button class="alt" onclick="logout()">退出</button><div id="who" class="muted"></div></div>
<div><p>各大平台登录入口：</p><p><span class="tag">微信 待开通</span><span class="tag">QQ 待开通</span><span class="tag">抖音 待开通</span><span class="tag">GitHub 待开通</span><span class="tag">Google 待开通</span><span class="tag">Apple 待开通</span></p>
<p class="muted">短信验证码未付费开通，不假装能发；忘记密码用注册时保存的恢复码找回。平台登录需配置永久免费密钥后开通，未开通前如实标注。</p></div></div></section>
<section class="card" id="hero"><h2>我的角色</h2><div id="herobox">登录后创建角色开始远征</div>
 <input id="hname" placeholder="角色名"><select id="hclass"></select>
 <button onclick="createHero()">创建角色</button><button class="alt" onclick="heal()">治疗回满（20金币）</button></section>
 <section id="map"><h2>世界地图（6大区域，怪物各不重复）</h2><div class="grid" id="regions"></div>
 <div class="card"><h3>战斗日志</h3><div id="log" style="white-space:pre-wrap">选择怪物开战，日志显示在这里</div></div></section>
 <section class="card" id="shop"><h2>商店与任务</h2><div id="shopbox" class="grid"></div><div id="questbox"></div></section>
 <section class="card" id="board"><h2>排行榜（真实玩家）</h2><div id="boardbox"></div></section>
</main><footer>© song · 苍穹远征 SkyForge Saga 原创品牌与代码 · 综合分类，大众可用</footer>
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

let WORLD=null,HERO=null;
async function loadAll(){try{WORLD=await api("/api/world");
 $("hclass").innerHTML=Object.entries(WORLD.classes).map(([k,v])=>\`<option value="\${k}">\${v.name} 血\${v.hp}攻\${v.atk}防\${v.def}</option>\`).join("");
 $("regions").innerHTML=WORLD.regions.map((r,i)=>\`<div class="card"><h3>\${esc(r.name)}</h3><p class="muted">\${r.min_level}级解锁</p>\`+
  r.monsters.map((m,j)=>\`<button class="alt" onclick="battle(\${i},\${j})">战【\${esc(m)}】</button>\`).join("")+"</div>").join("");
 $("shopbox").innerHTML=Object.entries(WORLD.shop).map(([k,v])=>\`<div class="card"><h3>\${esc(v.name)}</h3><p>\${v.price} 金币</p><button onclick="buy('\${k}')">购买</button></div>\`).join("");
 const lb=await api("/api/leaderboard");
 $("boardbox").innerHTML=lb.leaderboard.map((r,i)=>\`<p>\${i+1}. \${esc(r.name)}（\${esc(r.owner)}）\${r.level}级 · 胜\${r.wins}场</p>\`).join("")||"<p class=muted>暂无玩家，第一个上榜的就是你</p>";
 if(token){const d=await api("/api/hero");HERO=d.hero;
  $("herobox").innerHTML=HERO?\`<b>\${esc(HERO.name)}</b> \${WORLD.classes[HERO.class].name} · \${HERO.level}级 经验\${HERO.xp}/\${HERO.level*100}<br>
   血 \${HERO.hp}/\${HERO.maxhp} · 攻 \${HERO.atk} · 防 \${HERO.def} · 金币 \${HERO.gold} · 胜 \${HERO.wins} 负 \${HERO.losses}\`:"还没有角色，起个名字选职业创建吧";
  $("questbox").innerHTML="<h3>任务</h3>"+WORLD.quests.map(q=>\`<p>\${esc(q.name)}（奖\${q.gold}金币）
   <button class="alt" onclick="claim('\${q.key}')">\${d.claimed.includes(q.key)?"已领取":"领取奖励"}</button></p>\`).join("");}
 }catch(e){show(e.message);}}
async function createHero(){try{await api("/api/hero",{method:"POST",body:{name:$("hname").value,class:$("hclass").value}});show("角色创建成功，开始远征！");loadAll();}catch(e){show(e.message);}}
async function battle(r,m){try{const d=await api("/api/battle",{method:"POST",body:{region:r,monster:m}});
 $("log").textContent=d.log.join("\\n");loadAll();}catch(e){show(e.message);}}
async function heal(){try{await api("/api/heal",{method:"POST",body:{}});show("已治疗回满");loadAll();}catch(e){show(e.message);}}
async function buy(k){try{await api("/api/shop",{method:"POST",body:{item:k}});show("购买成功");loadAll();}catch(e){show(e.message);}}
async function claim(k){try{const d=await api("/api/quest/claim",{method:"POST",body:{key:k}});show("领取 "+d.gold_reward+" 金币");loadAll();}catch(e){show(e.message);}}

refresh();
</script></body></html>`;

const CLASSES={knight:{name:"圣光骑士",hp:140,atk:16,def:8},mage:{name:"元素法师",hp:95,atk:24,def:4},
 ranger:{name:"风行游侠",hp:115,atk:20,def:6},priest:{name:"恩典牧者",hp:110,atk:15,def:7}};
const REGIONS=[
 {name:"晨曦平原",min:1,monsters:[["野狼",40,8,2,20,12],["强盗",55,10,3,28,18],["巨型蜘蛛",70,12,4,36,22]]},
 {name:"翡翠森林",min:3,monsters:[["荆棘妖",110,15,5,55,35],["暗影豹",130,18,5,68,44],["古树守卫",180,16,10,90,60]]},
 {name:"熔火山脉",min:5,monsters:[["熔岩兽",220,22,9,120,80],["火焰术士",200,27,7,140,95],["熔火巨人",320,25,14,190,130]]},
 {name:"寒霜雪原",min:8,monsters:[["冰原熊",380,30,13,240,170],["霜语女巫",340,36,10,280,200],["雪原巨像",520,33,18,380,270]]},
 {name:"虚空裂隙",min:12,monsters:[["虚空行者",650,42,16,520,380],["裂隙魔君",900,50,20,750,550],["虚空吞噬者",1300,58,24,1100,800]]},
 {name:"苍穹之巅",min:16,monsters:[["堕落炽天使",1800,70,28,1800,1400],["苍穹审判者",2600,82,34,2800,2200]]}];
const SHOP={potion:{name:"生命药水（立即回80血）",price:30},weapon:{name:"精钢武器（攻击+3）",price:150},
 armor:{name:"守护铠甲（防御+2）",price:150},elixir:{name:"生命精华（上限+20并回满）",price:300}};
const QUESTS=[{key:"wins3",name:"初露锋芒：累计胜利3场",need:3,field:"wins",gold:100},
 {key:"wins15",name:"百战勇士：累计胜利15场",need:15,field:"wins",gold:400},
 {key:"level5",name:"崭露头角：达到5级",need:5,field:"level",gold:300}];
async function getHero(db,uid){return await db.prepare("SELECT * FROM sky_heroes WHERE user_id=?").bind(uid).first();}
async function productRoute(req,url,env,user){const path=url.pathname,db=env.DB;
 if(path==="/api/world")return json({ok:true,classes:CLASSES,regions:REGIONS.map(r=>({name:r.name,min_level:r.min,monsters:r.monsters.map(m=>m[0])})),shop:SHOP,quests:QUESTS});
 if(path==="/api/leaderboard"){const rows=(await db.prepare(
  "SELECT h.name,h.level,h.wins,u.name AS owner FROM sky_heroes h JOIN sky_users u ON u.id=h.user_id ORDER BY h.level DESC,h.wins DESC LIMIT 50").all()).results;
  return json({ok:true,leaderboard:rows});}
 if(!user&&path.startsWith("/api/"))return bad("请先登录",401);
 if(path==="/api/hero"&&req.method==="POST"){const b=await body(req);
  if(await getHero(db,user.id))return bad("已有角色，不能重复创建");
  const cls=CLASSES[b.class]?b.class:"knight",c=CLASSES[cls];
  const name=String(b.name||"").trim().slice(0,20);if(!name)return bad("请给角色起名");
  await db.prepare(`INSERT INTO sky_heroes(user_id,name,class,level,xp,hp,maxhp,atk,def,gold,wins,losses,created_at)
   VALUES(?,?,?,1,0,?,?,?,?,100,0,0,?)`).bind(user.id,name,cls,c.hp,c.hp,c.atk,c.def,now()).run();
  return json({ok:true,hero:await getHero(db,user.id)});}
 if(path==="/api/hero"){const h=await getHero(db,user.id);
  const claimed=h?(await db.prepare("SELECT quest_key FROM sky_quests WHERE user_id=?").bind(user.id).all()).results.map(r=>r.quest_key):[];
  const inv=h?(await db.prepare("SELECT item,COUNT(*) qty FROM sky_inventory WHERE user_id=? GROUP BY item").bind(user.id).all()).results:[];
  return json({ok:true,hero:h,claimed,inventory:inv});}
 if(path==="/api/battle"&&req.method==="POST"){const b=await body(req);const h=await getHero(db,user.id);
  if(!h)return bad("先创建角色"); if(h.hp<=5)return bad("血量太低，先治疗或买药水");
  const ri=Math.min(REGIONS.length-1,Math.max(0,+b.region||0)),region=REGIONS[ri];
  if(h.level<region.min)return bad(`需要 ${region.min} 级才能进入${region.name}`);
  const mi=Math.min(region.monsters.length-1,Math.max(0,+b.monster||0));
  const[mn,mhp0,matk,mdef,xpGain,goldGain]=region.monsters[mi];
  let mhp=mhp0,heroHp=h.hp;const log=[`你在${region.name}遭遇【${mn}】（血${mhp0} 攻${matk} 防${mdef}）`];
  for(let round=1;round<=30&&mhp>0&&heroHp>0;round++){
   const crit=Math.random()<0.15;
   const dmg=Math.max(1,Math.round((h.atk-mdef)*(0.85+Math.random()*0.4)*(crit?1.8:1)));
   mhp-=dmg;log.push(`第${round}回合：你${crit?"暴击":"攻击"}造成 ${dmg} 伤害，${mn}剩 ${Math.max(0,mhp)} 血`);
   if(mhp<=0)break;
   const mdmg=Math.max(1,Math.round((matk-h.def)*(0.85+Math.random()*0.4)));
   heroHp-=mdmg;log.push(`　${mn}反击造成 ${mdmg} 伤害，你剩 ${Math.max(0,heroHp)} 血`);}
  const win=mhp<=0;
  let level=h.level,xp=h.xp,atk=h.atk,def=h.def,maxhp=h.maxhp,gold=h.gold;
  if(win){xp+=xpGain;gold+=goldGain;log.push(`胜利！经验+${xpGain}，金币+${goldGain}`);
   while(xp>=level*100){xp-=level*100;level++;atk+=3;def+=1;maxhp+=20;heroHp=maxhp;log.push(`升级到 ${level} 级！攻击+3 防御+1 血量回满`);}}
  else{heroHp=Math.max(1,Math.round(maxhp*0.3));const lose=Math.min(gold,20);gold-=lose;
   log.push(`战败……被救回营地，血量恢复30%，损失金币 ${lose}`);}
  await db.prepare("UPDATE sky_heroes SET level=?,xp=?,hp=?,maxhp=?,atk=?,def=?,gold=?,wins=wins+?,losses=losses+? WHERE user_id=?")
   .bind(level,xp,Math.max(1,heroHp),maxhp,atk,def,gold,win?1:0,win?0:1,user.id).run();
  await db.prepare("INSERT INTO sky_battles(user_id,monster,result,log,created_at) VALUES(?,?,?,?,?)")
   .bind(user.id,mn,win?"win":"lose",log.join("\n"),now()).run();
  return json({ok:true,win,log,hero:await getHero(db,user.id)});}
 if(path==="/api/heal"&&req.method==="POST"){const h=await getHero(db,user.id);if(!h)return bad("先创建角色");
  if(h.gold<20)return bad("金币不足20"); if(h.hp>=h.maxhp)return bad("血量已满");
  await db.prepare("UPDATE sky_heroes SET hp=maxhp,gold=gold-20 WHERE user_id=?").bind(user.id).run();
  return json({ok:true,hero:await getHero(db,user.id)});}
 if(path==="/api/shop"&&req.method==="POST"){const b=await body(req);const item=SHOP[b.item];
  if(!item)return bad("商品不存在");const h=await getHero(db,user.id);if(!h)return bad("先创建角色");
  if(h.gold<item.price)return bad("金币不足");
  let sql="UPDATE sky_heroes SET gold=gold-? WHERE user_id=?";
  if(b.item==="potion")sql="UPDATE sky_heroes SET gold=gold-?,hp=MIN(maxhp,hp+80) WHERE user_id=?";
  if(b.item==="weapon")sql="UPDATE sky_heroes SET gold=gold-?,atk=atk+3 WHERE user_id=?";
  if(b.item==="armor")sql="UPDATE sky_heroes SET gold=gold-?,def=def+2 WHERE user_id=?";
  if(b.item==="elixir")sql="UPDATE sky_heroes SET gold=gold-?,maxhp=maxhp+20,hp=maxhp+20 WHERE user_id=?";
  await db.prepare(sql).bind(item.price,user.id).run();
  await db.prepare("INSERT INTO sky_inventory(user_id,item,created_at) VALUES(?,?,?)").bind(user.id,item.name,now()).run();
  return json({ok:true,hero:await getHero(db,user.id)});}
 if(path==="/api/quest/claim"&&req.method==="POST"){const b=await body(req);
  const q=QUESTS.find(x=>x.key===b.key);if(!q)return bad("任务不存在");
  const h=await getHero(db,user.id);if(!h)return bad("先创建角色");
  if(h[q.field]<q.need)return bad("任务还没完成");
  const ex=await db.prepare("SELECT * FROM sky_quests WHERE user_id=? AND quest_key=?").bind(user.id,q.key).first();
  if(ex)return bad("奖励已领取");
  await db.prepare("INSERT INTO sky_quests(user_id,quest_key,created_at) VALUES(?,?,?)").bind(user.id,q.key,now()).run();
  await db.prepare("UPDATE sky_heroes SET gold=gold+? WHERE user_id=?").bind(q.gold,user.id).run();
  return json({ok:true,gold_reward:q.gold,hero:await getHero(db,user.id)});}
 if(path==="/api/battles"){const rows=(await db.prepare("SELECT monster,result,created_at FROM sky_battles WHERE user_id=? ORDER BY id DESC LIMIT 30").bind(user.id).all()).results;
  return json({ok:true,battles:rows});}
 return null;}

export default { async fetch(req,env){
 const url=new URL(req.url), path=url.pathname, db=env.DB;
 try{ await ensure(db); }catch(e){ return bad("数据库未就绪："+e.message,500); }
 if(path==="/api/health") return json({ok:true,app:"苍穹远征 SkyForge Saga",version:"1.0",categories:CATEGORIES,time:now()});
 if(path==="/api/register"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), email=String(b.email||"").trim().toLowerCase(), name=String(b.name||"").trim().slice(0,30), pw=String(b.password||"");
  if(!/^1[3-9]\d{9}$/.test(phone)) return bad("手机号须为1开头、第二位3-9的11位大陆手机号");
  if(pw.length<6) return bad("密码至少6位");
  if(!name) return bad("请填昵称");
  if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("邮箱格式不对");
  const exist=await db.prepare("SELECT id FROM sky_users WHERE phone=? OR (email<>'' AND email=?)").bind(phone,email).first();
  if(exist) return bad("该手机号或邮箱已注册，请直接登录");
  const salt=rand(16), recovery="SF-"+rand(4)+"-"+rand(4);
  const r=await db.prepare("INSERT INTO sky_users(phone,email,name,pass_hash,salt,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?)")
   .bind(phone,email,name,await sha(salt+pw),salt,await sha(recovery),now()).run();
  const uid=r.meta.last_row_id;
  return json({ok:true,token:await makeSession(db,uid),recovery_code:recovery,user:{id:uid,phone,email,name},
   note:"请截图保存恢复码，忘记密码时用它找回；短信验证码未付费开通，不假装能发。"});
 }
 if(path==="/api/login"&&req.method==="POST"){ const b=await body(req);
  const acc=String(b.account||"").trim().toLowerCase(), pw=String(b.password||"");
  const u=await db.prepare("SELECT * FROM sky_users WHERE phone=? OR (email<>'' AND email=?)").bind(acc,acc).first();
  if(!u||await sha(u.salt+pw)!==u.pass_hash) return bad("账号或密码不对",401);
  return json({ok:true,token:await makeSession(db,u.id),user:pubUser(u)}); }
 if(path==="/api/reset"&&req.method==="POST"){ const b=await body(req);
  const phone=String(b.phone||"").trim(), code=String(b.recovery_code||"").trim().toUpperCase(), pw=String(b.new_password||"");
  if(pw.length<6) return bad("新密码至少6位");
  const u=await db.prepare("SELECT * FROM sky_users WHERE phone=?").bind(phone).first();
  if(!u||await sha(code)!==u.recovery_hash) return bad("手机号或恢复码不对",401);
  const salt=rand(16), recovery="SF-"+rand(4)+"-"+rand(4);
  await db.prepare("UPDATE sky_users SET pass_hash=?,salt=?,recovery_hash=? WHERE id=?").bind(await sha(salt+pw),salt,await sha(recovery),u.id).run();
  await db.prepare("DELETE FROM sky_sessions WHERE user_id=?").bind(u.id).run();
  return json({ok:true,recovery_code:recovery,note:"密码已重置，旧登录已全部退出，请保存新恢复码。"}); }
 const user=await auth(db,req);
 if(path==="/api/me"){ if(!user) return bad("未登录",401); return json({ok:true,user:pubUser(user)}); }
 if(path==="/api/change-password"&&req.method==="POST"){ if(!user) return bad("未登录",401); const b=await body(req);
  if(await sha(user.salt+String(b.old_password||""))!==user.pass_hash) return bad("旧密码不对",401);
  const pw=String(b.new_password||""); if(pw.length<6) return bad("新密码至少6位");
  const salt=rand(16);
  await db.prepare("UPDATE sky_users SET pass_hash=?,salt=? WHERE id=?").bind(await sha(salt+pw),salt,user.id).run();
  return json({ok:true}); }
 const pr=await productRoute(req,url,env,user);
 if(pr) return pr;
 if(path.startsWith("/api/")) return bad("接口不存在",404);
 return new Response(PAGE,{headers:{"content-type":"text/html;charset=utf-8"}});
}};
