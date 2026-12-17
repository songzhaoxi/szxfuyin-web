// 《衡枢智作 PivotMind》智能体大模型工作台 v1.1（2026-12-17 新增智能体导出/导入备份）（原创 © song）
// 蒸馏参考：Langflow（MIT，可视化智能体/RAG 流程、流程作 API）与 Dify（修改版 Apache 2.0，
// 智能体应用/知识库/工作流/运行日志板块）只学架构概念，本文件为原创实现，不复制其代码/品牌/界面。
// 真账号（手机号+密码、邮箱可选、恢复码找回/改密）+ D1 持久化（只新增 pivot_* 表）。
// 大模型调用：用户自填 OpenAI 兼容接口 Key（仅本次请求使用、不落库），未填 Key 时只跑真工具
// 与知识库检索并如实标注，绝不假装 AI 回复。短信/平台登录未配置，如实标注待开通。
const CATEGORIES = ["办公效率","学习教育","生活服务","商业经营","创作写作","编程开发","健康常识","福音信仰","其他综合"];
const TOOLS = ["knowledge","calculator","datetime","textstats"];
let ready = false;
async function ensure(db){
if(ready) return;
const stmts = [
`CREATE TABLE IF NOT EXISTS pivot_users(id INTEGER PRIMARY KEY AUTOINCREMENT,phone TEXT UNIQUE NOT NULL,email TEXT DEFAULT '',name TEXT NOT NULL,pass_hash TEXT NOT NULL,salt TEXT NOT NULL,recovery_hash TEXT NOT NULL,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS pivot_sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS pivot_agents(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,name TEXT NOT NULL,category TEXT NOT NULL,descr TEXT DEFAULT '',system_prompt TEXT DEFAULT '',model TEXT DEFAULT '',base_url TEXT DEFAULT 'https://openrouter.ai/api/v1',tools TEXT DEFAULT 'knowledge,calculator,datetime',published INTEGER DEFAULT 0,runs INTEGER DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS pivot_docs(id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id INTEGER NOT NULL,user_id INTEGER NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS pivot_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,agent_id INTEGER NOT NULL,user_id INTEGER NOT NULL,input TEXT NOT NULL,output TEXT NOT NULL,steps TEXT DEFAULT '[]',used_model TEXT DEFAULT '',created_at INTEGER NOT NULL)`,
];
for(const s of stmts) await db.prepare(s).run();
ready = true;
}
const enc = new TextEncoder();
async function sha(s){ const b = await crypto.subtle.digest("SHA-256", enc.encode(s));
return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");}
function rand(n){ const a="ABCDEFGHJKMNPQRSTUVWXYZ23456789"; let s="";
const buf=new Uint8Array(n); crypto.getRandomValues(buf);
for(const x of buf) s+=a[x%a.length]; return s;}
const now = ()=>Date.now();
function json(data,status=200){ return new Response(JSON.stringify(data),
{status,headers:{"content-type":"application/json;charset=utf-8","cache-control":"no-store"}});}
const bad=(msg,status=400)=>json({ok:false,error:msg},status);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function body(req){ try{ return await req.json();}catch{ return {};}}
async function auth(db,req){
const t=(req.headers.get("authorization")||"").replace(/^Bearer\s+/,"");
if(!t) return null;
const row=await db.prepare(`SELECT u.* FROM pivot_sessions s JOIN pivot_users u ON u.id=s.user_id
WHERE s.token_hash=? AND s.expires_at>?`).bind(await sha(t),now()).first();
return row||null;
}
async function makeSession(db,uid){ const t=rand(40);
await db.prepare("INSERT INTO pivot_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
.bind(await sha(t),uid,now()+30*864e5).run(); return t;}
const pubUser=u=>({id:u.id,phone:u.phone,email:u.email,name:u.name});

// 安全计算器：只允许数字与 + - * / (). %，递归下降求值，不用 eval
function calc(expr){
const s=String(expr).replace(/\s+/g,"");
if(!/^[0-9+\-*/().%]+$/.test(s)||s.length>120) throw new Error("表达式不合法");
let i=0;
const peek=()=>s[i];
function num(){ const m=/^\d*\.?\d+/.exec(s.slice(i)); if(!m) throw new Error("数字不合法");
i+=m[0].length; return parseFloat(m[0]);}
function factor(){ if(peek()==="-"){i++;return -factor();}
if(peek()==="+"){i++;return factor();}
if(peek()==="("){i++;const v=exprFn(); if(peek()!==")") throw new Error("括号不配对"); i++; return v;}
return num();}
function term(){ let v=factor();
while(peek()==="*"||peek()==="/"||peek()==="%"){ const op=s[i++]; const r=factor();
v=op==="*"?v*r:op==="/"?v/r:v%r;} return v;}
function exprFn(){ let v=term();
while(peek()==="+"||peek()==="-"){ const op=s[i++]; const r=term(); v=op==="+"?v+r:v-r;} return v;}
const v=exprFn(); if(i!==s.length||!isFinite(v)) throw new Error("计算失败"); return v;
}
// 知识检索：中文二元组 + 英文词重叠打分（RAG-lite，真实检索自有知识库）
function tokens(s){ const t=new Map(); const low=String(s).toLowerCase();
for(const w of low.match(/[a-z0-9]+/g)||[]) t.set(w,2);
const zh=low.replace(/[^\u4e00-\u9fff]/g,"");
for(const ch of zh) if(!t.has(ch)) t.set(ch,1);
for(let k=0;k<zh.length-1;k++) t.set(zh.slice(k,k+2),3);
return t; }
function retrieve(docs,query,top=3){ const q=tokens(query); if(!q.size) return [];
return docs.map(d=>{ const dt=tokens(d.title+" "+d.body); let hit=0;
for(const [x,w] of q) if(dt.has(x)) hit+=w;
return {doc:d,score:hit};})
.filter(x=>x.score>=2).sort((a,b)=>b.score-a.score).slice(0,top); }
async function runAgent(env,agent,user,input,apiKey){
const steps=[]; const tools=agent.tools.split(",").filter(Boolean);
let knowledge=[];
if(tools.includes("knowledge")){
const docs=(await env.DB.prepare("SELECT * FROM pivot_docs WHERE agent_id=?").bind(agent.id).all()).results;
knowledge=retrieve(docs,input);
steps.push({tool:"知识库检索",result:knowledge.length?
knowledge.map(k=>`《${k.doc.title}》命中${k.score}`).join("；"):"知识库无命中"});
}
const toolNotes=[];
if(tools.includes("calculator")){
const m=input.match(/[0-9][0-9+\-*/().%\s]*[0-9)]/);
if(m&&/[+\-*/%]/.test(m[0])){ try{ const v=calc(m[0]);
steps.push({tool:"计算器",result:`${m[0].trim()} = ${v}`}); toolNotes.push(`计算结果：${m[0].trim()} = ${v}`);
}catch(e){ steps.push({tool:"计算器",result:"表达式无法计算"});}}
}
if(tools.includes("datetime")&&/(几点|时间|日期|今天|星期)/.test(input)){
const t=new Date(now()+8*3600e3).toISOString().replace("T"," ").slice(0,16)+"（北京时间）";
steps.push({tool:"日期时间",result:t}); toolNotes.push("当前时间："+t);
}
if(tools.includes("textstats")&&/(字数|多少字|统计)/.test(input)){
const n=input.length; steps.push({tool:"文本统计",result:`输入共 ${n} 个字符`});
toolNotes.push(`输入共 ${n} 个字符`);
}
const kbText=knowledge.map(k=>`${k.doc.body}`).join("\n\n");
if(apiKey&&agent.model){
const base=(agent.base_url||"https://openrouter.ai/api/v1").replace(/\/+$/,"");
if(!/^https:\/\//.test(base)) throw new Error("模型接口地址必须是 https");
const sys=(agent.system_prompt||`你是「${agent.name}」，${agent.descr}。用中文简洁准确回答。`)
+(kbText?`\n\n优先依据以下知识库内容回答，不知道就如实说：\n${kbText}`:"")
+(toolNotes.length?`\n\n工具结果：${toolNotes.join("；")}`:"");
const res=await fetch(base+"/chat/completions",{method:"POST",
headers:{"content-type":"application/json",authorization:"Bearer "+apiKey},
body:JSON.stringify({model:agent.model,messages:[
{role:"system",content:sys},{role:"user",content:input}]})});
const data=await res.json().catch(()=>null);
if(!res.ok||!data?.choices?.[0]?.message?.content)
throw new Error("模型接口返回异常（HTTP "+res.status+"），请检查 Key、模型名与接口地址");
steps.push({tool:"大模型",result:`已调用 ${agent.model}`});
return {output:data.choices[0].message.content,steps,used_model:agent.model};
}
const parts=[];
if(kbText) parts.push("知识库检索结果：\n"+kbText);
if(toolNotes.length) parts.push(toolNotes.join("\n"));
if(!parts.length) parts.push("本次没有工具或知识库命中。");
parts.push("（未填模型 Key，本次只运行了真工具与知识库检索，未调用大模型生成回答。填入你自己的免费/付费模型 Key 并设置模型名后，即可得到大模型综合回答。）");
return {output:parts.join("\n\n"),steps,used_model:""};
}

export default {
async fetch(req,env){
const url=new URL(req.url), p=url.pathname, m=req.method;
await ensure(env.DB);
if(p==="/"&&m==="GET") return new Response(HOME,{headers:{"content-type":"text/html;charset=utf-8"}});
if(p==="/api/health") return json({ok:true,app:"衡枢智作 PivotMind",categories:CATEGORIES,tools:TOOLS,time:now()});
if(p==="/api/market"&&m==="GET"){
const q=(url.searchParams.get("q")||"").trim(), cat=url.searchParams.get("category")||"";
let rows=(await env.DB.prepare(`SELECT a.id,a.name,a.category,a.descr,a.model,a.tools,a.runs,u.name owner
FROM pivot_agents a JOIN pivot_users u ON u.id=a.user_id WHERE a.published=1
ORDER BY a.runs DESC,a.id DESC LIMIT 100`).all()).results;
if(cat) rows=rows.filter(r=>r.category===cat);
if(q) rows=rows.filter(r=>(r.name+r.descr).includes(q));
return json({ok:true,agents:rows});
}
if(p==="/api/register"&&m==="POST"){
const b=await body(req), phone=String(b.phone||"").trim(),
email=String(b.email||"").trim().toLowerCase(), name=String(b.name||"").trim().slice(0,30),
pw=String(b.password||"");
if(!/^1[3-9]\d{9}$/.test(phone)) return bad("手机号须为 1 开头、第二位 3–9 的 11 位大陆手机号");
if(pw.length<6) return bad("密码至少 6 位");
if(!name) return bad("请填昵称");
if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("邮箱格式不对");
if(await env.DB.prepare("SELECT id FROM pivot_users WHERE phone=?").bind(phone).first())
return bad("该手机号已注册，请直接登录");
if(email&&await env.DB.prepare("SELECT id FROM pivot_users WHERE email=?").bind(email).first())
return bad("该邮箱已被使用");
const salt=rand(16), code="PM-"+rand(4)+"-"+rand(4);
const r=await env.DB.prepare(`INSERT INTO pivot_users(phone,email,name,pass_hash,salt,recovery_hash,created_at)
VALUES(?,?,?,?,?,?,?)`).bind(phone,email,name,await sha(salt+pw),salt,await sha(code),now()).run();
const uid=r.meta.last_row_id;
return json({ok:true,token:await makeSession(env.DB,uid),recovery_code:code,
user:{id:uid,phone,email,name}});
}
if(p==="/api/login"&&m==="POST"){
const b=await body(req), acc=String(b.account||"").trim().toLowerCase(), pw=String(b.password||"");
const u=await env.DB.prepare("SELECT * FROM pivot_users WHERE phone=? OR (email<>'' AND email=?)")
.bind(acc,acc).first();
if(!u||u.pass_hash!==await sha(u.salt+pw)) return bad("账号或密码不对",401);
return json({ok:true,token:await makeSession(env.DB,u.id),user:pubUser(u)});
}
if(p==="/api/reset"&&m==="POST"){
const b=await body(req), phone=String(b.phone||"").trim(),
code=String(b.recovery_code||"").trim().toUpperCase(), pw=String(b.new_password||"");
if(pw.length<6) return bad("新密码至少 6 位");
const u=await env.DB.prepare("SELECT * FROM pivot_users WHERE phone=?").bind(phone).first();
if(!u||u.recovery_hash!==await sha(code)) return bad("手机号或恢复码不对",401);
const salt=rand(16), newCode="PM-"+rand(4)+"-"+rand(4);
await env.DB.prepare("UPDATE pivot_users SET pass_hash=?,salt=?,recovery_hash=? WHERE id=?")
.bind(await sha(salt+pw),salt,await sha(newCode),u.id).run();
await env.DB.prepare("DELETE FROM pivot_sessions WHERE user_id=?").bind(u.id).run();
return json({ok:true,recovery_code:newCode,note:"旧登录已全部退出，请用新密码登录并保存新恢复码"});
}
const user=await auth(env.DB,req);
if(p.startsWith("/api/")&&!user) return bad("请先登录",401);
if(p==="/api/me") return json({ok:true,user:pubUser(user)});
if(p==="/api/change-password"&&m==="POST"){
const b=await body(req);
if(user.pass_hash!==await sha(user.salt+String(b.old_password||""))) return bad("旧密码不对",401);
const pw=String(b.new_password||""); if(pw.length<6) return bad("新密码至少 6 位");
const salt=rand(16);
await env.DB.prepare("UPDATE pivot_users SET pass_hash=?,salt=? WHERE id=?")
.bind(await sha(salt+pw),salt,user.id).run();
return json({ok:true});
}
if(p==="/api/agents"&&m==="GET"){
const rows=(await env.DB.prepare("SELECT * FROM pivot_agents WHERE user_id=? ORDER BY id DESC")
.bind(user.id).all()).results;
return json({ok:true,agents:rows});
}
if(p==="/api/agents"&&m==="POST"){
const b=await body(req), name=String(b.name||"").trim().slice(0,40);
if(!name) return bad("请填智能体名称");
const cat=CATEGORIES.includes(b.category)?b.category:"其他综合";
const tools=(Array.isArray(b.tools)?b.tools:TOOLS).filter(t=>TOOLS.includes(t)).join(",")||"knowledge";
const base=String(b.base_url||"https://openrouter.ai/api/v1").trim();
if(!/^https:\/\//.test(base)) return bad("模型接口地址必须是 https");
const r=await env.DB.prepare(`INSERT INTO pivot_agents(user_id,name,category,descr,system_prompt,model,base_url,tools,published,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(user.id,name,cat,String(b.descr||"").slice(0,300),
String(b.system_prompt||"").slice(0,2000),String(b.model||"").slice(0,120),base,tools,
b.published?1:0,now(),now()).run();
return json({ok:true,id:r.meta.last_row_id});
}
if(p==="/api/agents/import"&&m==="POST"){
const b=await body(req), src=b.agent||{};
const name=String(src.name||"").trim().slice(0,40); if(!name) return bad("导入数据缺少智能体名称");
const cat=CATEGORIES.includes(src.category)?src.category:"其他综合";
const tools=String(src.tools||"knowledge").split(",").filter(t=>TOOLS.includes(t)).join(",")||"knowledge";
const base=String(src.base_url||"https://openrouter.ai/api/v1").trim();
if(!/^https:\/\//.test(base)) return bad("模型接口地址必须是 https");
const r=await env.DB.prepare(`INSERT INTO pivot_agents(user_id,name,category,descr,system_prompt,model,base_url,tools,published,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,0,?,?)`).bind(user.id,name,cat,String(src.descr||"").slice(0,300),
String(src.system_prompt||"").slice(0,2000),String(src.model||"").slice(0,120),base,tools,now(),now()).run();
let docs=0;
for(const d of (Array.isArray(b.docs)?b.docs:[]).slice(0,100)){
 const title=String(d.title||"").trim().slice(0,120), docBody=String(d.body||"").slice(0,20000);
 if(!title||!docBody) continue;
 await env.DB.prepare("INSERT INTO pivot_docs(agent_id,user_id,title,body,created_at) VALUES(?,?,?,?,?)")
 .bind(r.meta.last_row_id,user.id,title,docBody,now()).run(); docs++;}
return json({ok:true,id:r.meta.last_row_id,docs_imported:docs});
}
const am=p.match(/^\/api\/agents\/(\d+)(\/(docs|run|fork|export))?$/);
if(am){
const id=+am[1], sub=am[3]||"";
const agent=await env.DB.prepare("SELECT * FROM pivot_agents WHERE id=?").bind(id).first();
if(!agent) return bad("智能体不存在",404);
const mine=agent.user_id===user.id;
if(sub==="export"&&m==="GET"){
if(!agent.published&&!mine) return bad("该智能体未公开",403);
const docs=(await env.DB.prepare("SELECT title,body FROM pivot_docs WHERE agent_id=? ORDER BY id").bind(id).all()).results;
return json({ok:true,export_format:"pivotmind-agent-v1",agent:{name:agent.name,category:agent.category,
descr:agent.descr,system_prompt:agent.system_prompt,model:agent.model,base_url:agent.base_url,tools:agent.tools},
docs,note:"导出不含任何API Key（Key从不落库），可保存备份或导入到另一个账号。"});
}
if(sub==="fork"&&m==="POST"){
if(!agent.published&&!mine) return bad("该智能体未公开",403);
const r=await env.DB.prepare(`INSERT INTO pivot_agents(user_id,name,category,descr,system_prompt,model,base_url,tools,published,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,0,?,?)`).bind(user.id,agent.name+"（我的副本）",agent.category,agent.descr,
agent.system_prompt,agent.model,agent.base_url,agent.tools,now(),now()).run();
return json({ok:true,id:r.meta.last_row_id});
}
if(sub==="run"&&m==="POST"){
if(!mine&&!agent.published) return bad("该智能体未公开",403);
const b=await body(req), input=String(b.input||"").trim().slice(0,4000);
if(!input) return bad("请输入要问/要做的内容");
try{
const out=await runAgent(env,agent,user,input,String(b.api_key||"").trim());
await env.DB.prepare("INSERT INTO pivot_runs(agent_id,user_id,input,output,steps,used_model,created_at) VALUES(?,?,?,?,?,?,?)")
.bind(id,user.id,input,out.output,JSON.stringify(out.steps),out.used_model,now()).run();
await env.DB.prepare("UPDATE pivot_agents SET runs=runs+1 WHERE id=?").bind(id).run();
return json({ok:true,...out});
}catch(e){ return bad(e.message||"运行失败");}
}
if(sub==="docs"&&m==="GET"){
if(!mine) return bad("只能看自己智能体的知识库",403);
const rows=(await env.DB.prepare("SELECT id,title,body,created_at FROM pivot_docs WHERE agent_id=? ORDER BY id DESC")
.bind(id).all()).results;
return json({ok:true,docs:rows});
}
if(sub==="docs"&&m==="POST"){
if(!mine) return bad("只能给自己的智能体加知识",403);
const b=await body(req), title=String(b.title||"").trim().slice(0,80),
text=String(b.body||"").trim().slice(0,20000);
if(!title||!text) return bad("知识标题和内容都要填");
const r=await env.DB.prepare("INSERT INTO pivot_docs(agent_id,user_id,title,body,created_at) VALUES(?,?,?,?,?)")
.bind(id,user.id,title,text,now()).run();
return json({ok:true,id:r.meta.last_row_id});
}
if(!sub&&m==="PUT"){
if(!mine) return bad("只能改自己的智能体",403);
const b=await body(req);
const cat=CATEGORIES.includes(b.category)?b.category:agent.category;
const tools=(Array.isArray(b.tools)?b.tools:agent.tools.split(",")).filter(t=>TOOLS.includes(t)).join(",")||"knowledge";
const base=String(b.base_url||agent.base_url).trim();
if(!/^https:\/\//.test(base)) return bad("模型接口地址必须是 https");
await env.DB.prepare(`UPDATE pivot_agents SET name=?,category=?,descr=?,system_prompt=?,model=?,base_url=?,tools=?,published=?,updated_at=? WHERE id=?`)
.bind(String(b.name||agent.name).slice(0,40),cat,String(b.descr??agent.descr).slice(0,300),
String(b.system_prompt??agent.system_prompt).slice(0,2000),String(b.model??agent.model).slice(0,120),
base,tools,b.published?1:0,now(),id).run();
return json({ok:true});
}
if(!sub&&m==="DELETE"){
if(!mine) return bad("只能删自己的智能体",403);
await env.DB.prepare("DELETE FROM pivot_docs WHERE agent_id=?").bind(id).run();
await env.DB.prepare("DELETE FROM pivot_runs WHERE agent_id=?").bind(id).run();
await env.DB.prepare("DELETE FROM pivot_agents WHERE id=?").bind(id).run();
return json({ok:true});
}
}
const dm=p.match(/^\/api\/docs\/(\d+)$/);
if(dm&&m==="DELETE"){
const r=await env.DB.prepare("DELETE FROM pivot_docs WHERE id=? AND user_id=?").bind(+dm[1],user.id).run();
return r.meta.changes?json({ok:true}):bad("知识不存在或不是你的",404);
}
if(p==="/api/runs"&&m==="GET"){
const rows=(await env.DB.prepare(`SELECT r.id,r.input,r.output,r.steps,r.used_model,r.created_at,a.name agent_name
FROM pivot_runs r JOIN pivot_agents a ON a.id=r.agent_id WHERE r.user_id=?
ORDER BY r.id DESC LIMIT 50`).bind(user.id).all()).results;
return json({ok:true,runs:rows});
}
if(p==="/api/stats"&&m==="GET"){
const a=await env.DB.prepare("SELECT COUNT(*) c,COALESCE(SUM(runs),0) r FROM pivot_agents WHERE user_id=?").bind(user.id).first();
const d=await env.DB.prepare("SELECT COUNT(*) c FROM pivot_docs WHERE user_id=?").bind(user.id).first();
return json({ok:true,agents:a.c,total_runs:a.r,docs:d.c});
}
return bad("接口不存在",404);
}
};

const HOME = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>衡枢智作 PivotMind · 智能体大模型工作台</title>
<style>
*{box-sizing:border-box}body{margin:0;font-size:19px;line-height:1.6;font-family:system-ui,"PingFang SC","Microsoft YaHei",sans-serif;background:#0b1220;color:#eef2ff}
header{position:sticky;top:0;background:#101a30ee;padding:14px 20px;display:flex;gap:18px;align-items:center;flex-wrap:wrap;border-bottom:2px solid #d4af37}
.logo{font-size:28px;font-weight:900;color:#f5d67b}.logo small{display:block;font-size:14px;letter-spacing:3px;color:#9fb4dd}
nav{display:flex;gap:10px;flex-wrap:wrap;margin-left:auto}
button{font-size:19px;padding:12px 20px;border-radius:12px;border:1px solid #3b4f7d;background:#182647;color:#eef2ff;cursor:pointer}
button.gold{background:linear-gradient(135deg,#d4af37,#f5d67b);color:#231a02;font-weight:800;border:0}
button:disabled{opacity:.55;cursor:not-allowed}
main{max-width:1180px;margin:0 auto;padding:24px 18px 80px}
.hero h1{font-size:44px;margin:18px 0 8px}.hero p{font-size:21px;color:#c3d0ee;max-width:820px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px;margin:18px 0}
.card{background:#131f3a;border:1px solid #2b3d66;border-radius:18px;padding:20px}
.card h3{font-size:24px;margin:4px 0}.tag{display:inline-block;background:#24365f;border-radius:999px;padding:2px 14px;font-size:16px;color:#f5d67b}
input,textarea,select{width:100%;font-size:19px;padding:13px;border-radius:12px;border:1px solid #3b4f7d;background:#0e1830;color:#fff;margin:6px 0 14px}
label{font-weight:700}.row{display:flex;gap:12px;flex-wrap:wrap}.row>*{flex:1}
pre{white-space:pre-wrap;background:#0e1830;border-radius:12px;padding:16px;font-size:18px}
.note{color:#f5d67b}.muted{color:#9fb4dd}section{margin-top:38px}h2{font-size:32px}
@media(max-width:640px){.hero h1{font-size:34px}body{font-size:18px}}
</style></head><body>
<header><div class="logo">衡枢智作<small>PIVOTMIND</small></div>
<nav><button onclick="go('market')">智能体广场</button><button onclick="go('mine')">我的智能体</button>
<button onclick="go('create')">新建智能体</button><button onclick="go('runs')">运行记录</button>
<button class="gold" onclick="go('account')" id="accBtn">登录 / 注册</button></nav></header>
<main>
<div class="hero"><h1>人人都能造自己的智能体</h1>
<p>综合办公、学习、生活、商业、创作、编程、健康常识与福音信仰等分类。给智能体加知识库、开工具、填你自己的模型 Key，就能真实运行；不填 Key 也能跑知识检索与计算工具，如实标注，绝不假回复。</p></div>

<section id="market"><h2>智能体广场</h2>
<div class="row"><input id="mq" placeholder="搜智能体名称或介绍"><select id="mcat"><option value="">全部分类</option></select>
<button class="gold" onclick="loadMarket()">搜索</button></div><div class="grid" id="marketGrid"></div></section>

<section id="mine"><h2>我的智能体</h2><div id="stats" class="muted">登录后显示你的智能体与运行统计。</div>
<div class="grid" id="myGrid"></div></section>

<section id="create"><h2>新建 / 编辑智能体</h2><div class="card">
<input type="hidden" id="aid">
<label>名称</label><input id="aname" placeholder="例如：店铺客服助手">
<div class="row"><div><label>分类</label><select id="acat"></select></div>
<div><label>模型名（填了 Key 才调用）</label><input id="amodel" placeholder="例如 openrouter/free 或你开通的模型名"></div></div>
<label>介绍</label><input id="adescr" placeholder="一句话说明它能做什么">
<label>系统提示词（角色设定）</label><textarea id="aprompt" rows="3" placeholder="你是……回答要……"></textarea>
<label>模型接口地址（OpenAI 兼容，https）</label><input id="abase" value="https://openrouter.ai/api/v1">
<label>工具（可多选）</label><div class="row" id="atools"></div>
<label><input type="checkbox" id="apub" style="width:auto"> 公开到广场（别人可运行、可复制副本）</label><br>
<button class="gold" onclick="saveAgent()">保存智能体</button> <span id="saveMsg" class="note"></span>
</div></section>

<section id="work"><h2>运行与知识库</h2><div class="card">
<label>选择我的智能体</label><select id="workSel"></select>
<label>你的模型 Key（只用于本次运行，不保存到服务器；没有可留空）</label>
<input id="apiKey" type="password" placeholder="sk-…（留空则只跑工具与知识检索）">
<label>输入任务 / 问题（可试：算一下 128*36+9 ；或问知识库里写过的内容）</label>
<textarea id="runInput" rows="3"></textarea>
<button class="gold" onclick="runAgent()">▶ 运行智能体</button>
<pre id="runOut">运行结果会显示在这里，并保存到运行记录。</pre>
<hr><h3 style="font-size:24px">给这个智能体加知识</h3>
<label>知识标题</label><input id="docTitle" placeholder="例如：店铺退换货规则">
<label>知识内容</label><textarea id="docBody" rows="4" placeholder="把资料粘贴进来，运行时会真实检索命中段落"></textarea>
<button onclick="addDoc()">加入知识库</button> <span id="docMsg" class="note"></span>
<div id="docList"></div></div></section>

<section id="runs"><h2>运行记录</h2><div id="runList" class="muted">登录后显示最近 50 次真实运行。</div></section>

<section id="account"><h2>账号</h2><div class="card">
<p class="muted">手机号注册：1 开头、第二位 3–9 的 11 位大陆手机号，密码至少 6 位。注册后会给恢复码，务必保存，找回密码靠它。短信验证码尚未付费开通，不假装能发；各大平台一键登录待开通（需各平台开发者审核），开通前请用手机号/邮箱登录。</p>
<div class="row"><button disabled>微信登录（待开通）</button><button disabled>抖音登录（待开通）</button>
<button disabled>QQ 登录（待开通）</button><button disabled>GitHub 登录（待开通）</button></div>
<h3>注册</h3><div class="row"><input id="rphone" placeholder="手机号"><input id="rname" placeholder="昵称"></div>
<div class="row"><input id="remail" placeholder="邮箱（可选，也可登录）"><input id="rpw" type="password" placeholder="密码至少6位"></div>
<button class="gold" onclick="register()">注册并登录</button>
<h3>登录</h3><div class="row"><input id="lacc" placeholder="手机号或邮箱"><input id="lpw" type="password" placeholder="密码"></div>
<button class="gold" onclick="login()">登录</button> <button onclick="logout()">退出</button>
<h3>找回 / 改密码</h3><div class="row"><input id="xphone" placeholder="手机号"><input id="xcode" placeholder="恢复码 PM-XXXX-XXXX"></div>
<input id="xnew" type="password" placeholder="新密码至少6位">
<button onclick="resetPw()">用恢复码重置</button>
<div class="row"><input id="cold" type="password" placeholder="旧密码"><input id="cnew" type="password" placeholder="新密码"></div>
<button onclick="changePw()">改密码</button>
<pre id="accMsg">未登录</pre></div></section>
<footer class="muted">衡枢智作 PivotMind © song · 原创智能体工作台 · 模型费用由你自己的 Key 所在平台结算，本站不扣款。</footer>
</main>
<script>
const CATS=${JSON.stringify(CATEGORIES)};
const TOOLNAMES={knowledge:"知识库检索",calculator:"计算器",datetime:"日期时间",textstats:"文本统计"};
let token=localStorage.getItem("pm_token")||"", myAgents=[];
const $=id=>document.getElementById(id);
function go(id){document.getElementById(id).scrollIntoView({behavior:"smooth"})}
async function api(path,opt={}){const h={"content-type":"application/json"};
  if(token)h.authorization="Bearer "+token;
  const r=await fetch(path,{method:opt.method||"GET",headers:h,
    body:opt.body?JSON.stringify(opt.body):undefined});
  return r.json();}
function fillCats(){for(const c of CATS){$("mcat").innerHTML+='<option>'+c+'</option>';
  $("acat").innerHTML+='<option>'+c+'</option>';}
  $("atools").innerHTML=Object.keys(TOOLNAMES).map(t=>
    '<label><input type="checkbox" class="tool" value="'+t+'" checked style="width:auto"> '+TOOLNAMES[t]+'</label>').join("");}
async function loadMarket(){const q=encodeURIComponent($("mq").value),c=encodeURIComponent($("mcat").value);
  const d=await api("/api/market?q="+q+"&category="+c);
  $("marketGrid").innerHTML=d.agents.length?d.agents.map(a=>
    '<div class="card"><span class="tag">'+a.category+'</span><h3>'+a.name+'</h3><p>'+(a.descr||"")+
    '</p><p class="muted">作者 '+a.owner+' · 已运行 '+a.runs+' 次</p>'+
    '<button onclick="forkAgent('+a.id+')">复制成我的智能体</button></div>').join("")
    :'<div class="card">广场还没有公开智能体。登录后新建一个并勾选公开，第一个就是你的。</div>';}
async function forkAgent(id){if(!token)return alert("请先登录");
  const d=await api("/api/agents/"+id+"/fork",{method:"POST",body:{}});
  alert(d.ok?"已复制到我的智能体":d.error);loadMine();}
async function loadMine(){if(!token)return;
  const d=await api("/api/agents"); if(!d.ok)return; myAgents=d.agents;
  const s=await api("/api/stats");
  $("stats").textContent="我的智能体 "+s.agents+" 个 · 知识 "+s.docs+" 条 · 累计运行 "+s.total_runs+" 次";
  $("myGrid").innerHTML=myAgents.length?myAgents.map(a=>
    '<div class="card"><span class="tag">'+a.category+(a.published?" · 已公开":" · 私有")+'</span><h3>'+a.name+
    '</h3><p>'+(a.descr||"")+'</p><p class="muted">运行 '+a.runs+' 次 · 模型 '+(a.model||"未设置")+'</p>'+
    '<button onclick="editAgent('+a.id+')">编辑</button> <button onclick="pickWork('+a.id+')">运行/知识库</button> '+
    '<button onclick="delAgent('+a.id+')">删除</button></div>').join("")
    :'<div class="card">还没有智能体，去下面新建第一个。</div>';
  $("workSel").innerHTML=myAgents.map(a=>'<option value="'+a.id+'">'+a.name+'</option>').join("");
  loadDocs(); loadRuns();}
function editAgent(id){const a=myAgents.find(x=>x.id===id);if(!a)return;
  $("aid").value=a.id;$("aname").value=a.name;$("acat").value=a.category;$("amodel").value=a.model;
  $("adescr").value=a.descr;$("aprompt").value=a.system_prompt;$("abase").value=a.base_url;
  $("apub").checked=!!a.published;
  document.querySelectorAll(".tool").forEach(t=>t.checked=a.tools.split(",").includes(t.value));
  go("create");}
function pickWork(id){$("workSel").value=id;loadDocs();go("work");}
async function delAgent(id){if(!confirm("确定删除这个智能体及其知识与记录？"))return;
  await api("/api/agents/"+id,{method:"DELETE"});loadMine();loadMarket();}
async function saveAgent(){if(!token)return alert("请先登录");
  const b={name:$("aname").value,category:$("acat").value,descr:$("adescr").value,
    system_prompt:$("aprompt").value,model:$("amodel").value,base_url:$("abase").value,
    tools:[...document.querySelectorAll(".tool:checked")].map(t=>t.value),published:$("apub").checked};
  const id=$("aid").value;
  const d=id?await api("/api/agents/"+id,{method:"PUT",body:b})
            :await api("/api/agents",{method:"POST",body:b});
  $("saveMsg").textContent=d.ok?"已保存 ✓":d.error;
  if(d.ok){$("aid").value="";loadMine();loadMarket();}}
async function runAgent(){if(!token)return alert("请先登录");
  const id=$("workSel").value; if(!id)return alert("先新建智能体");
  $("runOut").textContent="运行中…";
  const d=await api("/api/agents/"+id+"/run",{method:"POST",
    body:{input:$("runInput").value,api_key:$("apiKey").value}});
  $("runOut").textContent=d.ok?d.output+"\\n\\n— 步骤 —\\n"+d.steps.map(s=>s.tool+"："+s.result).join("\\n"):d.error;
  loadMine();}
async function addDoc(){const id=$("workSel").value;if(!id)return alert("先新建智能体");
  const d=await api("/api/agents/"+id+"/docs",{method:"POST",
    body:{title:$("docTitle").value,body:$("docBody").value}});
  $("docMsg").textContent=d.ok?"已加入知识库 ✓":d.error;loadDocs();}
async function loadDocs(){const id=$("workSel").value;if(!id||!token)return;
  const d=await api("/api/agents/"+id+"/docs");if(!d.ok)return;
  $("docList").innerHTML=d.docs.length?d.docs.map(x=>
    '<div class="card"><h3>'+x.title+'</h3><p>'+x.body.slice(0,200)+'</p>'+
    '<button onclick="delDoc('+x.id+')">删除这条知识</button></div>').join("")
    :'<p class="muted">这个智能体还没有知识，先加一条试试。</p>';}
async function delDoc(id){await api("/api/docs/"+id,{method:"DELETE"});loadDocs();}
async function loadRuns(){if(!token)return;const d=await api("/api/runs");if(!d.ok)return;
  $("runList").innerHTML=d.runs.length?d.runs.map(r=>
    '<div class="card"><span class="tag">'+r.agent_name+(r.used_model?" · "+r.used_model:" · 工具/检索")+
    '</span><p><b>问：</b>'+r.input+'</p><pre>'+r.output+'</pre></div>').join("")
    :"还没有运行记录，去运行一次。";}
async function register(){const d=await api("/api/register",{method:"POST",body:{
  phone:$("rphone").value,name:$("rname").value,email:$("remail").value,password:$("rpw").value}});
  if(d.ok){token=d.token;localStorage.setItem("pm_token",token);
    $("accMsg").textContent="注册成功，欢迎 "+d.user.name+"\\n恢复码（务必保存）: "+d.recovery_code;
    $("accBtn").textContent=d.user.name;loadMine();}
  else $("accMsg").textContent=d.error;}
async function login(){const d=await api("/api/login",{method:"POST",
  body:{account:$("lacc").value,password:$("lpw").value}});
  if(d.ok){token=d.token;localStorage.setItem("pm_token",token);
    $("accMsg").textContent="登录成功，欢迎 "+d.user.name;$("accBtn").textContent=d.user.name;loadMine();}
  else $("accMsg").textContent=d.error;}
function logout(){token="";localStorage.removeItem("pm_token");$("accMsg").textContent="已退出";
  $("accBtn").textContent="登录 / 注册";}
async function resetPw(){const d=await api("/api/reset",{method:"POST",body:{
  phone:$("xphone").value,recovery_code:$("xcode").value,new_password:$("xnew").value}});
  $("accMsg").textContent=d.ok?"重置成功，新恢复码: "+d.recovery_code+"（"+d.note+"）":d.error;}
async function changePw(){const d=await api("/api/change-password",{method:"POST",
  body:{old_password:$("cold").value,new_password:$("cnew").value}});
  $("accMsg").textContent=d.ok?"密码已改 ✓":d.error;}
$("workSel").addEventListener("change",loadDocs);
fillCats();loadMarket();if(token)loadMine();
</script></body></html>`;
