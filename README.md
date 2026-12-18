# agent-checkin

本机桌面 AI Agent 应用的静默每日签到工具。目标是**不打开软件窗口**，复用本机已有的登录态，查询签到状态，并在有可领取奖励时自动领取。

> 非官方工具，与各应用及其厂商无关。

## 当前进度

- 已实现 Loomy 适配器，并验证了**无 Loomy 进程时的认证与积分查询**：
  - 环境：Windows、Node.js 24.15、Loomy 2.0.2。
  - 读取本机 Loomy 的已有登录态，直接调用
    `GET https://loomy.xunfei.cn/api/workspace/auth/points-summary`，返回 HTTP 200。
- 2026-12-18 当天 Loomy 已处于 `claimed`（已签到）状态，因此
  `POST /api/workspace/points/daily-check-in` 的领取动作还没有机会实际执行。
  需在下一个业务日、打开 Loomy 之前运行 `--claim` 完成最终验证。
- 服务端如要求安全验证（`FREE_REWARD_VERIFICATION_REQUIRED`），工具不会绕过，
  会提示在 Loomy 中手动完成。
- PhanthyWork 和豆包工作只完成了初步调研，尚未实现适配器，见
  [调研记录](docs/research.md)。

## 快速开始

环境要求：Windows 10/11、Node.js >= 22.13（开发时使用 24.15）。

前置条件：当前 Windows 账户已经打开过 Loomy 并完成登录，登录 Cookie 仍然有效。

```powershell
# 只查询签到状态和积分，不领取
node .\loomy-checkin.mjs

# 今日可签到时自动领取；已签到则跳过
node .\loomy-checkin.mjs --claim

# 供自动化脚本使用
node .\loomy-checkin.mjs --claim --json
```

常用选项：

| 选项 | 说明 |
| --- | --- |
| `--claim` | 状态为 `available` 时调用领取接口；已签到时不重复请求 |
| `--json` | 输出 JSON |
| `--data-dir <path>` | 指定 Loomy 用户数据目录，默认 `%USERPROFILE%\.loomy` |
| `-h`, `--help` | 显示帮助 |

退出码：`0` 正常；`2` 表示服务端要求安全验证；`1` 其他错误。

## 工作原理

Loomy 适配器的调用链：

1. 从用户数据目录读取 `Cache\auth\profile.json` 中的 Loomy 服务地址。
2. 读取 Electron 分区 `persist:loomy-auth` 的 Cookies 数据库，找到
   `loomy_web_session`。
3. 用 `Local State` 中的 `os_crypt.encrypted_key` 调用当前 Windows 用户的
   DPAPI 解出 AES-256 密钥，再解密 Chromium `v10` Cookie。
4. 直接向 Loomy 的积分接口发请求，不启动 Loomy，不保存密码，也不记录 Cookie。

脚本**不依赖 Loomy 安装目录**。不管 Loomy 安装在哪个盘符或目录，它依赖的是
登录后写入 `%USERPROFILE%\.loomy` 的用户数据。

## 仓库结构

```text
.
├─ loomy-checkin.mjs              # Loomy 适配器 / CLI PoC
├─ package.json
├─ docs/
│  ├─ research.md                 # 各应用调研结论、架构建议和下一步
│  └─ verification-loomy.md       # 2026-12-18 Loomy 验证记录
├─ LICENSE
└─ README.md
```

## 能否上传 GitHub 并在其他机器使用

可以上传**代码**。在另一台 Windows 机器上，只要那台机器也安装并登录了 Loomy，
脚本就会读取那台机器自己的登录态；不需要安装路径相同，也不需要拷贝本机的
`%USERPROFILE%\.loomy`。每台机器、每个账号的登录态不同，不能共用 Cookie。

不要上传或提交：`%USERPROFILE%\.loomy`、Loomy 的 `Local State`、Cookies 数据库，
以及解密后的 Cookie 或密钥。当前 `.gitignore` 已排除这些文件。

当前限制：

- 只支持 Windows；Cookie 解密依赖 Windows DPAPI。
- 目前只适配 Chromium `v10` Cookie 格式，Loomy 升级 Electron 或改变加密方式后
  可能需要更新。
- 依赖各应用的私有接口或桌面会话，应用升级后可能失效。
- 公开分发或商用前，请自行确认对应应用的服务条款、账号风控规则和合规要求。

## 已验证范围与限制

详见 [Loomy 验证记录](docs/verification-loomy.md)。简要结论：

- 已验证：本机已有登录态可被脱离 Loomy 进程读取；认证、积分查询、签到状态查询正常。
- 未验证：实际领取 POST、领取后的积分变化、服务端可能要求的安全验证或风控状态。
- 2026-12-18 未在 Loomy 窗口中确认当天签到是自动领取还是手动点击；工具会在下一个
  业务日直接调用领取接口来验证。

## License

[MIT](LICENSE)
