# 《星视》福音短视频 v1.0（服务器版）

原创品牌与代码 © song / 福音传递爱 · 星语。

## 蒸馏来源（只参考架构，不复制代码）

| 来源 | 许可证 | 蒸馏到的架构 |
|---|---|---|
| Loops（github.com/joinloops/loops-server，476★，2026-12-11 仍在更新） | AGPL-3.0 | 竖屏上下滑、推荐/关注双流、话题标签、评论/点赞/分享、创作者主页 |
| PeerTube（github.com/Chocobozzz/PeerTube，15473★，2026-12-13 仍在更新） | AGPL-3.0 | 频道/视频数据模型、媒体分片存储与 Range 边下边播、转码/HLS 的边界认知 |

两者都是 AGPL-3.0：直接复制代码会强制星视也按 AGPL 开源，所以星视全部原创实现，
只学架构思路，不含对方代码、品牌、界面素材。

## 已真实实现（本地 35 项自动测试全过，`node test.mjs`）

- **与星聊同账号**：绑定星聊同一个 D1，星聊注册的邮箱直接登录星视；闪烁名字（七彩/金色/冰蓝）、LV 等级、勋章与星聊一致（同一套 users 表字段）
- **竖屏上下滑信息流**：推荐（互动加权+新鲜度排序）/ 关注双流，滑到哪条播哪条，点击暂停/播放
- **真上传**：视频/图片 ≤200MB，900KB 分片上传带进度条，存 D1 `media_chunks`，Range 边下边播能拖进度
- **合法公开片源**：可填你有权的 https 直链发布；不接盗版、非 https 直接拒绝
- **互动全套**：点赞、收藏、评论、转发分享（系统分享/复制链接）、关注作者、播放计数
- **搜索**：视频标题/文案/话题/作者 + 星语号搜人，点话题进话题流
- **福音特色**：每条可标圣经经文出处；12 款不重复天使特效（天使之翼/白鸽橄榄/伯利恒之星/圣灵火焰/彩虹之约/挪亚方舟/生命河/金色号角/橄榄枝环/新耶路撒冷/晨星之光/恩典雨露）
- **个人主页**：粉丝/关注/获赞、作品九宫格、关注按钮；发布 +20 经验、评论 +2 经验
- **诚实空状态**：没人发视频时信息流就是空的，不放假视频充数
- 安全：PBKDF2 密码哈希、会话 30 天、只能删自己的视频、拦 localStorage 也不白屏

## 文件

| 文件 | 说明 |
|---|---|
| `worker.js` | Worker 后端 + 内嵌前端单页（全部代码一个文件，首次请求自动建表） |
| `schema.sql` | 建表 SQL（手动预建/核对用；只新增 `xingshi_*` 表） |
| `wrangler.toml` | 绑定星聊同一个 D1（同账号），不用 R2、不绑卡 |
| `test.mjs` | 本地真测试：SQLite 模拟 D1 跑通注册→上传→发布→互动全链路 |
| `package.json` | `npm test` 跑测试 |

## 部署（需 song 单独批准后执行，今天未发布）

```bash
cd xingshi-server
wrangler deploy   # 用 song 已登录的 Cloudflare；只新增 xingshi-server Worker
```

然后在 Cloudflare 控制台给它绑自定义域 `xingshi.szxfuyin.com`
（或取消 wrangler.toml 里 routes 两行注释再 deploy）。不动 szxfuyin.com 现有网站、星聊和其它 Worker。
部署后打开 `https://xingshi.szxfuyin.com/api/health` 看到 `{"ok":true,"app":"星视",...}` 就是通了，
家人朋友手机打开网址，用星聊账号登录就能刷、能发。

## 免费额度与真实边界（实话）

- **D1 免费总量 5GB（不刷新）**：星聊+星视共用。短视频压缩到约 10–20MB 一条，大约能存 250–500 条；存满要删旧视频。扩容要开通 R2（绑付款方式），现在不开通、不绑卡、不花钱。
- **没有服务器转码/HLS**：PeerTube 那套转码需要常开服务器跑 ffmpeg，Cloudflare 免费 Worker 做不了。星视 v1 直接播原文件（MP4/WebM），所以建议发 MP4；MOV 部分安卓机可能播不了。以后有自己服务器再加转码。
- **Workers 免费每天 10 万次请求**：刷视频每条一次播放计数+媒体分片请求，家人朋友几十人用足够；人多了再优化。
- 找回密码：注册时发恢复码（只显示一次、哈希存库），忘记密码用恢复码重置；邮件/短信验证码接口已预留，配置后真发（见下）。
- 内容审核 v1 靠人工：作者可删自己的视频；举报/审核后台是下一阶段。

## 下一阶段（等 song 试用后按纠正排）

举报与审核、视频封面抽帧、@提及与通知、直播（需服务器）、转码/HLS（需服务器或付费）、与星聊互跳入口。

## 各大平台账号登录（OAuth）

登录页有 Google/GitHub/X/Facebook/微信/抖音/QQ/微博 入口，邮箱登录保留。
每个平台要在其开发者后台申请网站应用，回调地址填
`https://xingshi.szxfuyin.com/api/auth/oauth/<平台>/callback`，
再把密钥配到 Cloudflare Worker `xingshi-server` 环境变量（Secret）：
GOOGLE_CLIENT_ID/SECRET、GITHUB_CLIENT_ID/SECRET、X_CLIENT_ID/SECRET、
FACEBOOK_CLIENT_ID/SECRET、WECHAT_APP_ID/SECRET、DOUYIN_CLIENT_KEY/DOUYIN_CLIENT_SECRET、
QQ_APP_ID/QQ_APP_KEY、WEIBO_APP_KEY/WEIBO_APP_SECRET。
未配置的平台显示「待开通」不假登录；开通说明页 https://xingshi.szxfuyin.com/oauth-setup 。
配置后授权登录自动建号/绑号，与星聊同账号 D1。微信/抖音需企业资质审核，Google/GitHub 免费较快。
小红书/西瓜视频：分享面板已加（复制链接去平台粘贴，无网页一键分享）；登录入口已加但诚实标注——小红书未公开网站 OAuth、西瓜无独立 OAuth（账号与抖音互通，开通抖音登录即可），不假登录。


## 邮箱 / 手机号注册登录与找回密码（v2.1）

- 登录/注册页可切换「邮箱 / 手机号」：手机号+密码注册登录（大陆 11 位校验，+86 自动识别，国际号码带 +），
  注册时可同时绑定另一种（邮箱+手机号同一账号，两种都能登录）；已有账号可用 `POST /api/auth/bind` 补绑。
- 与星聊同 D1 `users` 表：只新增 `phone/recovery_hash/recovery_salt` 列和 `auth_codes` 表，不改星聊原有列，
  星聊邮箱登录不受影响。纯手机号账号的 `email` 存内部占位（`phone_…@phone.xingshi.local`，因星聊表 email 为 NOT NULL）。
- 找回密码：`POST /api/auth/forgot` → `POST /api/auth/reset`。
  - 邮件验证码：配 Worker 环境变量 `RESEND_API_KEY` + `MAIL_FROM`（发件域名需在 Resend 验证）后真发 6 位验证码。
  - 短信验证码：配 `TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN/TWILIO_FROM`，或通用 `SMS_WEBHOOK_URL`（可选 `SMS_WEBHOOK_TOKEN`，
    POST JSON `{phone,code,text}` 接国内短信服务商网关）后真发。
  - 未配置时诚实提示用注册恢复码重置，不假装已发。验证码 10 分钟有效、错 5 次作废；
    重置成功后旧会话全部失效并换新恢复码。`GET /api/auth/config` 可查开通状态。
