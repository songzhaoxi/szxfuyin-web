#!/usr/bin/env node
// 星语 <-> DSH Go 出站中继连接器（原创 © song / 福音传递爱）
// 在 DSH Go 本机 Linux 环境运行，Node 18+，无第三方依赖。
// 它主动连星语中继服务器（HTTPS）配对/心跳/轮询任务，不需要星语页面
// 直连本机 http://127.0.0.1:3080（会被浏览器拦截）。
//
// 用法：
//   node connector.mjs --pair XXXX-XXXX     首次配对（配对码在星语远程页生成）
//   node connector.mjs                      之后直接运行（token 存在本机状态文件）
//   node connector.mjs --once               只跑一轮心跳+轮询后退出（测试用）
// 环境变量：
//   RELAY_BASE        中继地址，默认 https://ai.szxfuyin.com
//   DSH_LOCAL_URL     本机 DSH 地址，默认 http://127.0.0.1:3080
//   RELAY_STATE_FILE  状态文件，默认 ~/.xingyu-dsh-relay.json
//   XINGYU_DSH_EXEC_URL  可选：经 Chief 确认的本机任务执行 HTTP 接口。
//                     设置后任务会 POST {title,prompt} 到该地址并回传响应文本；
//                     未设置时如实回传 unverified，绝不伪造 Chief 回复。
//   XINGYU_DSH_EXEC_TOKEN 可选：执行接口的 Bearer token（只存本机环境变量）。
import { readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RELAY_BASE = (process.env.RELAY_BASE || "https://ai.szxfuyin.com").replace(/\/$/, "");
const DSH_LOCAL_URL = (process.env.DSH_LOCAL_URL || "http://127.0.0.1:3080").replace(/\/$/, "");
const STATE_FILE = process.env.RELAY_STATE_FILE || join(homedir(), ".xingyu-dsh-relay.json");
const EXEC_URL = process.env.XINGYU_DSH_EXEC_URL || "";
const EXEC_TOKEN = process.env.XINGYU_DSH_EXEC_TOKEN || "";
const TEAM_FILE = process.env.XINGYU_TEAM_FILE || join(homedir(), ".xingyu-team.json");
const args = process.argv.slice(2);
const pairIdx = args.indexOf("--pair");
const pairCode = pairIdx >= 0 ? String(args[pairIdx + 1] || "") : (process.env.PAIR_CODE || "");
const once = args.includes("--once");

function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, "utf8")); } catch { return {}; }
}
function saveState(s) {
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
  try { chmodSync(STATE_FILE, 0o600); } catch {}
}
async function relay(path, { method = "GET", token = "", body = null } = {}) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  let payload = null;
  if (body !== null) { headers["content-type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(RELAY_BASE + path, { method, headers, body: payload,
    signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
// 真实探测本机 DSH：任何 HTTP 响应（含 401/403 会话校验）都算引擎在跑。
async function probeDsh() {
  try {
    const res = await fetch(DSH_LOCAL_URL + "/", { method: "GET",
      redirect: "manual", signal: AbortSignal.timeout(3000) });
    return { reachable: true, http_status: res.status,
      detail: `本机 DSH ${DSH_LOCAL_URL} 有 HTTP 响应（${res.status}）` };
  } catch (e) {
    return { reachable: false, http_status: 0,
      detail: `本机 DSH ${DSH_LOCAL_URL} 无响应：${e && e.cause ? e.cause.code || e.message : e.message}` };
  }
}
// Chief 团队名单：读本机 ~/.xingyu-team.json（JSON 数组 [{name,role,status}]，
// 由 Chief 维护），随心跳上报给星语远程页显示；没有该文件就上报空名单，不编造。
function loadTeam() {
  try {
    const arr = JSON.parse(readFileSync(TEAM_FILE, "utf8"));
    if (Array.isArray(arr)) return arr.slice(0, 50);
  } catch {}
  return [];
}
async function executeTask(task, dsh) {
  if (EXEC_URL) {
    const res = await fetch(EXEC_URL, { method: "POST",
      headers: { "content-type": "application/json",
        ...(EXEC_TOKEN ? { authorization: `Bearer ${EXEC_TOKEN}` } : {}) },
      body: JSON.stringify({ title: task.title, prompt: task.prompt }),
      signal: AbortSignal.timeout(120000) });
    const text = await res.text();
    if (!res.ok) return { status: "failed", error: `执行接口 HTTP ${res.status}: ${text.slice(0, 500)}` };
    return { status: "done", result: text.slice(0, 20000) };
  }
  // 执行接口未证实：如实上报，不伪造 Chief/DS-Bot 回复。
  return { status: "unverified",
    result: `连接器已收到任务「${task.title || "无标题"}」。本机 DSH 探测：${dsh.detail}。` +
      `Chief/DS-Bot 的任务执行接口尚未证实，本连接器没有伪造回复；` +
      `请让 Chief 确认本机执行接口后，用 XINGYU_DSH_EXEC_URL 指向它再重启连接器。任务原文：${task.prompt}` };
}

async function main() {
  let state = loadState();
  if (!state.connector_token) {
    if (!pairCode) {
      console.error("尚未配对：请先在星语远程页生成配对码，再运行 node connector.mjs --pair XXXX-XXXX");
      process.exit(2);
    }
    const r = await relay("/api/relay/pair", { method: "POST",
      body: { pair_code: pairCode, connector_name: "DSH Go 本机连接器" } });
    if (!r.data.ok) { console.error("配对失败：", r.data.error || r.status); process.exit(1); }
    state = { channel_id: r.data.channel_id, connector_token: r.data.connector_token, relay_base: RELAY_BASE };
    saveState(state);
    console.log("配对成功，频道", state.channel_id, "（token 已存本机状态文件，不外发）");
  }
  const token = state.connector_token;
  let lastHeartbeat = 0;
  for (;;) {
    const dsh = await probeDsh();
    if (Date.now() - lastHeartbeat >= 20000 || once) {
      const hb = await relay("/api/relay/heartbeat", { method: "POST", token, body: { dsh, team: loadTeam() } })
        .catch(e => ({ status: 0, data: { error: e.message } }));
      if (hb.data.ok) { lastHeartbeat = Date.now(); console.log(new Date().toISOString(), "心跳 ok，", dsh.detail); }
      else console.error("心跳失败：", hb.data.error || hb.status);
    }
    const next = await relay("/api/relay/tasks/next", { token })
      .catch(e => ({ status: 0, data: { error: e.message } }));
    if (next.data.ok && next.data.task) {
      const task = next.data.task;
      console.log("收到任务", task.id, task.title || "");
      let out;
      try { out = await executeTask(task, dsh); }
      catch (e) { out = { status: "failed", error: String(e.message || e).slice(0, 500) }; }
      const back = await relay(`/api/relay/tasks/${task.id}/result`,
        { method: "POST", token, body: out }).catch(e => ({ data: { error: e.message } }));
      console.log("任务回传", task.id, out.status, back.data.ok ? "ok" : ("失败 " + (back.data.error || "")));
    } else if (!next.data.ok) {
      console.error("轮询失败：", next.data.error || next.status);
    }
    if (once) break;
    await new Promise(r => setTimeout(r, 5000));
  }
}
main().catch(e => { console.error("连接器出错：", e.message || e); process.exit(1); });
