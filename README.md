# 星聊服务器版（部署到 song 自己的 Cloudflare）

原创代码 © song / 福音传递爱 · 星语。不复制微信/信仰等第三方素材与代码。

一个 Worker 同时跑**前端页面 + 后端 API**，全部数据存 **D1**（免费方案：**不开通 R2、不绑付款方式**），
图片/语音/视频切成 ≤900KB 分片存 D1 的 `media_chunks` 表，播放按片拼接流式返回支持 Range。
绑上域名 `xingliao.szxfuyin.com` 后，家人朋友打开网址注册就能真多人聊天，
和现在的 Muse 托管版**两个服务器同时用**互不影响（账号数据各自独立，不互通）。

## 功能

- 邮箱注册 / 登录（PBKDF2 哈希存密码，不存明文；会话 token 30 天）
- 聊天室：建房生成邀请码、邀请码加入、消息 3 秒轮询拉取、2 分钟内撤回
- 图片 / 视频 / 语音消息：D1 分片上传（900KB 一片）带进度条，单文件上限 200MB，
  播放走 Range 边下边播、能拖进度。**1 小时视频要先压缩**（压到约 75MB 再发）；
  D1 免费总量只有 5GB，存满要删旧视频——容量有限，这是免费方案的实话
- ✨ 星语智能助手：底部「星语」页 AI 聊天，走星语服务器
  `https://xingyu-api.szxfuyin.com/api/chat` 免费模型、限流自动换；
  每人填自己的免费 OpenRouter Key（只存自己手机浏览器，不上传服务器），不填不能聊
- 朋友圈：发帖（文字/图片/视频）、点赞、评论
- 个人主页：闪烁流光名字（七彩/金色/冰蓝）、LV 等级、勋章墙、星语号、头像上传、个人介绍
- 气泡样式 11 款：星空、金色皇冠、彩虹流光、天使守护、挪亚方舟、伯利恒之星、
  鸽子橄榄枝、新耶路撒冷、火焰、冰霜、玫瑰
- 二维码加好友：我的二维码（星语号）+ 扫一扫（浏览器支持时）+ 星语号/邮箱/名字搜索

## 文件

| 文件 | 说明 |
|---|---|
| `worker.js` | Worker 后端 + 内嵌前端单页（全部代码就这一个文件） |
| `schema.sql` | D1 建表 SQL |
| `wrangler.toml` | 绑定配置（只绑 D1 `DB`，不用 R2、不用绑卡） |
| `README.md` | 本说明 |

## 部署步骤（song 本人登录 Cloudflare 操作，或授权后由 Muse 在浏览器里操作）

前提：电脑装 Node.js，然后 `npm install -g wrangler`，`wrangler login`（浏览器里登录你自己的 Cloudflare，不用把密码给任何人）。

```bash
cd xingliao-server

# 1) 建 D1 数据库，记下返回的 database_id
wrangler d1 create xingliao-db

# 2) 把 database_id 填进 wrangler.toml 的 REPLACE_WITH_YOUR_D1_DATABASE_ID

# 3) 建表
wrangler d1 execute xingliao-db --remote --file=./schema.sql

# 4) 部署 Worker（不用建 R2，不用绑卡）
wrangler deploy
```

部署完先打开 `https://xingliao-server.<你的子域>.workers.dev/api/health`，
看到 `{"ok":true,...,"db":true,"media":"d1-chunks"}` 就是通了。

### 绑域名 xingliao.szxfuyin.com

Cloudflare 控制台 → Workers 和 Pages → `xingliao-server` → 设置 → 域和路由 →
添加自定义域 → 填 `xingliao.szxfuyin.com` → 保存。等几分钟证书生效后，
打开 `https://xingliao.szxfuyin.com` 就是星聊。
（只新增这一条子域名，不动 szxfuyin.com 现有网站和其它 Worker。）

## 免费额度（Cloudflare 免费计划）

- **Workers**：每天 10 万次请求，按天刷新——聊天轮询每 3 秒一次，
  家人朋友几十人用足够；人多了先把轮询间隔调大。
- **D1**：**5GB 存储总量（不刷新）**、每天 500 万行读 / 10 万行写按天刷新。
  文字消息够用很久；图片/语音/视频也存这里，5GB 大约存 60 多个压缩后的
  1 小时视频（每个约 75MB）或上千张图片。存满要删旧媒体；
  以后想扩容再开通 R2（要绑付款方式，付费前先确认），现在不开通、不绑卡。
- **星语 AI**：走 OpenRouter 免费模型，每人用自己的免费 Key，有每日限额，限流自动换模型。
- 超出免费额度 Cloudflare 不会自动扣费（免费计划直接限流/报错），
  要升级付费计划必须你本人确认。

## 两个服务器同时用

- Muse 托管版星聊：继续在 Muse 里用，数据在 Muse 服务器。
- 本包部署版：`xingliao.szxfuyin.com`，数据在你自己 Cloudflare，
  任何人打开网址都能注册聊天——**多人真聊天靠这个版**。
- 两边账号/消息不互通；以后想只留自己服务器版，把 Muse 版停用即可。

## 说明与边界

- 二维码图片由 `api.qrserver.com` 在线生成（只传星语号，不传密码）；
  介意的话可换成本地 QR 库，接口不用改。
- 扫一扫依赖浏览器 `BarcodeDetector`（安卓 Chrome 支持较好），
  不支持时自动退回手动输入星语号。
- 语音消息用浏览器录音（MediaRecorder），需用户授权麦克风。
- 长视频原画质文件很大：单文件上限 200MB，1 小时视频请先在手机压缩
  （约 75MB）再发；900KB 一片逐片上传，传的时候请勿关页面。
- 已建过旧版表（uploads/upload_parts）的数据库不用改：新版媒体表
  media_files/media_chunks 会在首次上传时自动创建，旧表留着无害。
- 找回密码邮件还没接（需要邮件服务配置）；先用注册邮箱+密码保管好，
  管理员可在 D1 控制台重置 `users` 表的 `pass_hash/salt`。

<!-- deploy xingliao -->
