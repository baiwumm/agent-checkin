# Loomy 静默直连验证记录

日期：2026-12-18（Asia/Shanghai）

记录时的环境：

- Windows 10/11 桌面环境。
- Node.js 24.15.0。
- Loomy 2.0.2，用户已在本机登录过 Loomy。
- 验证前后均确认没有 Loomy 进程在运行。

## 1. 验证目标

确认在**不启动 Loomy、不打开 Loomy 窗口**的情况下，能否复用本机已有登录态：

1. 读取 Loomy 的登录 Cookie；
2. 请求 Loomy 的积分/签到接口；
3. 正确解析签到状态与积分数据。

## 2. 实际验证步骤

PoC 位于仓库根目录 `loomy-checkin.mjs`。它读取：

- `%USERPROFILE%\.loomy\Cache\auth\profile.json` 中的账号服务地址；
- `%USERPROFILE%\.loomy\Partitions\loomy-auth\Network\Cookies` 中的登录 Cookie；
- `%USERPROFILE%\.loomy\Local State` 中的 `os_crypt.encrypted_key`。

随后使用当前 Windows 用户的 DPAPI 解出 AES-256 密钥，按 Chromium `v10` 格式
解密 Cookie，并直接请求：

```text
GET https://loomy.xunfei.cn/api/workspace/auth/points-summary
```

请求头使用解密后的 `loomy_web_session` Cookie，以及 Loomy 前端使用的
`Origin`/`Referer`。

## 3. 验证结果

### 3.1 签到状态查询

运行：

```powershell
node .\loomy-checkin.mjs --json
```

返回 HTTP 200，核心数据：

```json
{
  "app": "loomy",
  "action": "status-only",
  "businessDate": "2026-12-18",
  "dailyCheckIn": {
    "status": "claimed",
    "amount": 5000,
    "businessDate": "2026-12-18",
    "resetsAt": "2026-12-18T16:00:00.000Z"
  },
  "pointsBefore": {
    "permanent": 6459,
    "daily": 4993
  }
}
```

结论：

- 未启动 Loomy 进程时，DPAPI → AES-256-GCM → Cookie 解密链可正常完成。
- Loomy 服务端接受该 Cookie，`points-summary` 接口可访问。
- 工具可以读取当天的签到状态、奖励金额和积分。
- `resetsAt` 的 UTC 时间对应北京时间 2026-12-19 00:00。

### 3.2 领取路径

运行：

```powershell
node .\loomy-checkin.mjs --claim --json
```

因为 2026-12-18 的业务状态已经是 `claimed`，工具返回：

```json
{
  "app": "loomy",
  "action": "already-claimed"
}
```

没有重复调用领取接口，这符合“已签到不重复领取”的设计。

## 4. 尚未验证的部分

当天已无可领取的积分，因此以下内容尚未被实际执行验证：

- `POST /api/workspace/points/daily-check-in` 的真实响应；
- 领取后的积分变化，以及奖励进入 `permanent` 还是 `daily`；
- 服务端是否要求安全验证（`FREE_REWARD_VERIFICATION_REQUIRED`）；
- `X-Loomy-Reward-Verification` 验证头对应的验证码流程；
- 其他风控状态和不同账号类型的行为。

这些信息来自 Loomy 2.0.2 自带前端代码的阅读，而不是本次领取成功的结果。

## 5. 下一步复测方法

在一个新的业务日、**先不要打开 Loomy**，运行：

```powershell
node .\loomy-checkin.mjs --claim --json
```

预期：

- 若 `dailyCheckIn.status` 为 `available`，工具调用领取接口；
- 领取后重新查询 `points-summary`，并在输出的 `pointsDelta` 中显示积分变化；
- 若服务端要求验证，工具以退出码 `2` 结束并提示到 Loomy 中手动完成验证。

测试完成后不要重复运行无保护的 POST 请求；领取逻辑应保持“当日幂等”。

## 6. 敏感数据处理

验证过程中用于分析应用代码的临时目录、解密后的 AES 密钥和 Cookie 已删除；
仓库中没有保存任何 Cookie、密钥、账号 token 或 Loomy 用户数据。
