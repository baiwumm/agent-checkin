# 本地 AI Agent 每日签到工具调研记录

日期：2026-12-18（Asia/Shanghai）

## 1. 目标与范围

目标是在本机做一个「一键签到」工具：不打开各 AI Agent 的窗口，复用已经登录的
账号会话，查询每日奖励状态并在可领取时领取。

本机有三个重点调研对象：

| 应用 | 版本 | 本机安装位置（仅示例） |
| --- | --- | --- |
| 豆包工作 | 2.39.25 | `D:\doubaowork` |
| Loomy | 2.0.2 | `D:\loomy` |
| PhanthyWork | 2.56.1 | `D:\phanthycode\PhanthyWork` |

本机还安装有 Qwen 办公、AutoClaw、MiniMax Code、WorkBuddy、ZCode、Today、妙手等
其他 AI 类应用，本次未逐一调研。

调研方法以**只读**为主：查看安装目录和用户数据目录、解析 Electron `app.asar` 和
WebView2 前端资源、检查应用自带接口路径。本次调研没有把任何 Cookie、token、
密码或密钥写入仓库或提交到版本控制；验证期间产生的临时解密文件已经删除，
也没有通过模拟点击或绕过验证码来领取奖励。

## 2. 逐个应用调研结果

### 2.1 Loomy 2.0.2

**应用形态与登录态**

- Electron 应用，前端代码位于安装目录的 `resources/app.asar`。
- 用户数据目录：`%USERPROFILE%\.loomy`。
- 登录态使用 Electron 分区 `persist:loomy-auth`，本地 Cookie 名为
  `loomy_web_session`。
- 登录 Cookie 位于该分区的 Chromium Cookies 数据库中，密文为 Chromium `v10` 格式：
  Windows DPAPI 保护过的 AES-256 密钥，配 AES-256-GCM。新版 Chromium 的 Cookie
  明文带 32 字节 SHA-256(host_key) 前缀。
- 账号服务地址来自 `Cache\auth\profile.json` 的 `account.serviceUrl`，当前是
  `https://loomy.xunfei.cn`。

**积分与签到接口**

从 Loomy 自己的前端代码中确认了以下调用：

```text
GET  /api/workspace/auth/points-summary
     返回用户积分以及 dailyCheckIn 状态

POST /api/workspace/points/daily-check-in
     请求体：{ "businessDate": "YYYY-MM-DD" }
```

`dailyCheckIn` 的状态值有 `available`、`claimed`、`inactive`；奖励金额为整数，
业务日期格式为 `YYYY-MM-DD`。领取接口可能返回
`FREE_REWARD_VERIFICATION_REQUIRED`（需要安全验证），并通过
`X-Loomy-Reward-Verification` 请求头传递验证编号；验证流程是前端可见的验证码
流程，不应绕过。

**已验证结果**

2026-12-18 在 Loomy 进程完全未运行的情况下，使用本机已有登录态直接请求
`points-summary` 返回 HTTP 200：

```json
{
  "permanent": 6459,
  "daily": 4993,
  "dailyCheckIn": {
    "status": "claimed",
    "amount": 5000,
    "businessDate": "2026-12-18",
    "resetsAt": "2026-12-18T16:00:00.000Z"
  }
}
```

结论：

- 无进程读取签到状态、积分以及无界面复用登录态已确认可行。
- 当日签到已处于 `claimed`，因此实际 POST 领取、领取后的积分变化、可能的验证码
  或风控分支还没有验证。
- 重置时间 `2026-12-18T16:00:00Z` 对应北京时间 2026-12-19 00:00。
- 当日已签到究竟是 Loomy 打开后自动领取还是手动点击，本次调研无法确认。
- 前端代码里，每日签到只在个人账号（`teamId` 为空）路径下使用 `dailyCheckIn`；
  团队账号可能不开放每日签到，后续需要单独验证。

### 2.2 PhanthyWork 2.56.1

**应用形态与登录态**

- 安装目录下同时有桌面程序 `PhanthyWork.exe` 和 `phanthy-codeo.exe`。
- 浏览器配置位于 `%LOCALAPPDATA%\com.phanthy.work.desktop\EBWebView`，符合
  WebView2 结构；前端资源位于安装目录的 `_up_\dist\assets`。
- 用户目录 `%USERPROFILE%\.phanthy-code` 下有配置、凭据和会话相关文件。目前
  `.credentials.json` 的顶层键为 `claudeAiOauth`，这看起来是 Claude 相关凭据，
  不一定是每日活动的身份凭据。

**每日活动接口**

前端代码里有「每日活动」/「每日启动奖励」页面，文案明确写着“签到奖励和参与
状态以服务端返回为准”。页面会出现这些状态：

```text
eligible_today, granted_today, risk_review,
campaign_paused, budget_paused, ineligible
```

从 `activityStore-*.js` 中确认了以下本地接口（前端会带可选的 Bearer token）：

```text
GET  /api/daily-activity/account
GET  /api/daily-activity/session
GET  /api/daily-activity/session-key
POST /api/daily-activity/register
POST /api/daily-activity/summary
POST /api/daily-activity/claim
GET  /api/daily-activity/rewards?type=daily_login
```

这些本地接口对应上游 OAuth/活动接口：

```text
POST /api/oauth/desktop-installations/register
POST /api/oauth/activities/summary
POST /api/oauth/activities/daily-login/claim
GET  /api/oauth/rewards
```

关键细节：

- 注册桌面安装时提交公钥（`public_key`）。
- 查询活动摘要时使用桌面会话接口返回的 `inference_public_key`。
- 领取接口的幂等键为 `daily:${installationId}:${businessDate}`。
- 前端文案有“每日启动奖励”，活动依赖桌面会话/安装实例；不能仅凭一个普通
  Cookie 就认定可以无进程领取。

**结论与待验证点**

- 可行性中等：能看到完整的签到接口，但身份链包含桌面安装实例、公钥和桌面会话，
  可能依赖 `phanthy-codeo.exe` 或应用本地服务正在运行。
- 尚未验证本地接口是否需要应用进程、端口、授权 token 或签名。
- 下一步应先确认 `phanthy-codeo.exe` 是否提供本地 HTTP 服务，以及最少需要哪些
  进程/参数才能拿到桌面 session；如果必须启动桌面进程，就不符合“完全不打开软件”
  的原始目标，需要重新定义可接受的边界。

### 2.3 豆包工作 2.39.25

**应用形态与登录态**

- 安装目录为 `D:\doubaowork`（示例路径），存在 `app\local_webcontents`。
- 用户数据位于 `%LOCALAPPDATA%\DoubaoWork\User Data`，整体符合 Chromium/CEF
  profile 结构，有 Cookies、Local Storage、IndexedDB 等。
- Cookies 中能看到 `.doubao.com`、`www.doubao.com`、`pwww.doubao.com`、
  `uu.doubao.com`、`vr.doubao.com`，以及 `.bytedance.com`、`.feishu.cn` 等域名。

**调研结果**

- 在本地 `app\local_webcontents` 的入口脚本和资源包中搜索
  `签到`、`checkin`、`dailySign` 等标识，没有找到明确的签到实现或接口。
- 说明签到页面大概率是服务端下发的远程网页，而不是打包在本地的逻辑。
- 目前没有确认具体签到 URL、请求参数或认证方式。

**结论与待验证点**

- 可行性未知，需要抓取打开签到页面时的网络请求，或检查缓存/日志后确认。
- 如果只是远程 H5 页面，可选路线包括：复制 Chromium Cookie 后用无头浏览器访问，
  或找到页面调用的积分接口直接请求；两条路线都仍需实测登录态和接口。

## 3. 可行性汇总

| 应用 | 登录态 | 签到接口 | 无进程状态查询 | 实际领取 | 当前判断 |
| --- | --- | --- | --- | --- | --- |
| Loomy | 已确认：DPAPI Cookie | 已确认 | 已验证 | 待下一个业务日 | 高 |
| PhanthyWork | 有桌面安装/会话线索 | 已确认本地 API + 上游路径 | 未验证 | 未验证 | 中 |
| 豆包工作 | 已确认存在 Chromium Cookies | 尚未找到 | 未验证 | 未验证 | 未知 |

## 4. 设计建议

### 4.1 适配器架构

后续不宜把所有应用逻辑写进一个脚本，建议保留一个 core runner 和每个应用一个
adapter，统一成类似下面的接口：

```text
detect()         # 找到当前机器的应用用户数据，不依赖安装路径
readAuth()       # 只读复用本机登录态
getStatus()      # 查询今天是否可签到，返回统一状态
claim()          # 只在 available 时调用领取接口
verify()         # 重新查询状态/积分，确认领取结果
```

统一状态至少包括：

```text
available / claimed / inactive / verification_required
risk_review / expired_login / unsupported / error
```

### 4.2 运行原则

- 默认只查询；领取必须显式开启。已签到时不重复调用领取接口。
- 每天按业务日期执行一次，并记录幂等键或本地执行记录，避免重复副作用。
- 领取后重新读取积分或状态，确认积分变化；不要仅凭 HTTP 200 判断成功。
- 登录失效、需要验证码、风控审核或活动暂停时，明确区分并提示用户。
- 不保存密码，不记录 Cookie/token/密钥，不绕过验证码和风控。
- 不把安装路径写死；优先读取用户数据目录，因为安装位置与登录态无关。

### 4.3 安全与发布边界

- 仓库只提交代码，不提交任何本机登录数据。
- 换机器使用时，每台机器都要独立登录对应应用，不能共享 Cookie。
- 当前 Loomy 方案 Windows-only（依赖 DPAPI）；macOS/Linux 需要另做凭据解密适配。
- 调用的是应用私有接口，升级后可能失效；公开分发或商用前需自行确认服务条款
  和账号风险。

## 5. 下一步

1. **Loomy 实际领取验证（最高优先级）**：在下一个业务日、Loomy 尚未启动时运行
   `node loomy-checkin.mjs --claim`，确认领取接口、积分变化、验证码/风控分支。
2. 将当前 PoC 拆为 core + adapter，并补充说明文档和可测试的 mock 数据。
3. 调研 PhanthyWork 本地服务与桌面 session 的最小依赖，再决定是否实现适配器。
4. 调研豆包工作签到页面的实际网络请求；确认是直接 HTTP 还是必须借助浏览器会话。
5. 最终再做定时任务、托盘/一键界面和多个应用的汇总状态。

## 6. 未决问题

- Loomy 的 `points/daily-check-in` 在真实可领取日会返回什么结构，是否需要验证码，
  以及积分变化落在 `permanent` 还是 `daily` 字段。
- Loomy 团队账号/不同账号类型下 `dailyCheckIn` 是否会出现其他状态或为空。
- PhanthyWork 的桌面会话、公钥和安装 ID 在应用不运行时是否仍然可用。
- 豆包工作签到页面的接口路径、鉴权方式和是否存在自动化风控。
- 后续是否支持 macOS/Linux，以及是否引入图形界面或 Windows 计划任务。
