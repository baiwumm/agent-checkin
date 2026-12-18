#!/usr/bin/env node
/**
 * Loomy silent check-in PoC.
 *
 * It reuses the Loomy login that already exists on this Windows account:
 *   - reads the loomy_web_session cookie from Loomy's Electron profile;
 *   - decrypts it with the Windows DPAPI key in Loomy's Local State;
 *   - calls Loomy's own points API directly, without opening Loomy.
 *
 * Only the standard library is used (Node.js >= 22.5 for node:sqlite).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

const DEFAULT_BASE_URL = 'https://loomy.xunfei.cn';
const COOKIE_NAME = 'loomy_web_session';
const VERIFICATION_HEADER = 'X-Loomy-Reward-Verification';
const CHROME_EPOCH_OFFSET_MS = 11644473600000n;
const REQUEST_TIMEOUT_MS = 20_000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

class LoomyError extends Error {
  constructor(message, { code, status, payload } = {}) {
    super(message);
    this.name = 'LoomyError';
    this.code = code;
    this.status = status;
    this.payload = payload;
  }
}

class RewardVerificationRequiredError extends LoomyError {
  constructor(message, options) {
    super(message, options);
    this.name = 'RewardVerificationRequiredError';
  }
}

function fail(message) {
  throw new LoomyError(message);
}

function resolveDataDir(explicitDir) {
  if (explicitDir) {
    return path.resolve(explicitDir);
  }

  const candidates = [
    path.join(os.homedir(), '.loomy'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'loomy-desktop-v2'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'loomy'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    const cookiesPath = path.join(candidate, 'Partitions', 'loomy-auth', 'Network', 'Cookies');
    if (fs.existsSync(cookiesPath)) {
      return candidate;
    }
  }

  return candidates[0];
}

function readProfile(dataDir) {
  const profilePath = path.join(dataDir, 'Cache', 'auth', 'profile.json');
  let profile = null;

  try {
    profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      fail(`无法读取 Loomy 登录配置 ${profilePath}: ${error.message}`);
    }
  }

  const rawBaseUrl = profile?.account?.serviceUrl || DEFAULT_BASE_URL;
  let parsed;
  try {
    parsed = new URL(rawBaseUrl);
  } catch {
    fail(`Loomy 登录配置中的服务地址无效: ${rawBaseUrl}`);
  }

  if (parsed.protocol !== 'https:') {
    fail('Loomy 服务地址必须是 HTTPS，拒绝通过明文连接发送登录态。');
  }

  return {
    serviceUrl: rawBaseUrl.replace(/\/+$/, ''),
    hostname: parsed.hostname.toLowerCase(),
  };
}

function runPowerShell(script, timeoutMs = 20_000) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const systemPowershell = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : null;
  const candidates = [
    process.env.POWERSHELL_EXE,
    'pwsh.exe',
    'powershell.exe',
    systemPowershell,
  ].filter(Boolean);

  let lastSpawnError = null;
  for (const executable of [...new Set(candidates)]) {
    const result = spawnSync(
      executable,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        stdio: 'ignore',
        windowsHide: true,
        timeout: timeoutMs,
      },
    );

    if (result.error?.code === 'ENOENT') {
      lastSpawnError = result.error;
      continue;
    }
    if (result.error) {
      fail(`无法运行 PowerShell 进行 DPAPI 解密: ${result.error.message}`);
    }
    if (result.status !== 0) {
      fail(`PowerShell DPAPI 解密失败（退出码 ${result.status ?? '未知'}）。`);
    }
    return;
  }

  throw new LoomyError(
    `找不到 PowerShell，无法调用 Windows DPAPI 解密本地登录态${
      lastSpawnError ? `: ${lastSpawnError.message}` : ''
    }`,
  );
}

function unprotectDpapi(blob) {
  if (process.platform !== 'win32') {
    fail('当前版本的 Loomy 静默签到仅支持 Windows（依赖 Windows DPAPI）。');
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomy-checkin-dpapi-'));
  const keyPath = path.join(tempDir, 'key.bin');
  const errorPath = path.join(tempDir, 'error.txt');
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  const script = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $raw = [Convert]::FromBase64String('${blob.toString('base64')}')
  $key = [System.Security.Cryptography.ProtectedData]::Unprotect(
    $raw,
    $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
  )
  [System.IO.File]::WriteAllBytes(${quote(keyPath)}, $key)
} catch {
  [System.IO.File]::WriteAllText(${quote(errorPath)}, $_.Exception.ToString())
  exit 1
}
`;

  try {
    runPowerShell(script);
    if (!fs.existsSync(keyPath)) {
      fail('DPAPI 解密没有返回密钥。');
    }
    const key = fs.readFileSync(keyPath);
    if (key.length !== 32) {
      fail(`DPAPI 解密得到的密钥长度异常（${key.length} 字节，预期 32）。`);
    }
    return key;
  } catch (error) {
    if (fs.existsSync(errorPath)) {
      const detail = fs.readFileSync(errorPath, 'utf8').trim();
      if (detail) {
        error.message = `${error.message}\n${detail}`;
      }
    }
    throw error;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function decryptV10Cookie(encrypted, key, hostKey) {
  if (
    encrypted.length < 3 + 12 + 16 ||
    encrypted[0] !== 0x76 ||
    encrypted[1] !== 0x31 ||
    encrypted[2] !== 0x30
  ) {
    const prefix = encrypted.subarray(0, 3).toString('ascii');
    fail(`不支持的 Loomy Cookie 加密格式（${JSON.stringify(prefix)}）。`);
  }

  const nonce = encrypted.subarray(3, 15);
  const ciphertext = encrypted.subarray(15, encrypted.length - 16);
  const tag = encrypted.subarray(encrypted.length - 16);

  let plaintext;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    fail(`Loomy Cookie 解密失败（可能登录态已变化，或 Loomy 升级了加密方式）: ${error.message}`);
  }

  // Chromium 130+ prefixes the cookie value with SHA-256(host_key).
  const hostDigest = crypto.createHash('sha256').update(hostKey).digest();
  if (plaintext.length >= 32 && crypto.timingSafeEqual(plaintext.subarray(0, 32), hostDigest)) {
    plaintext = plaintext.subarray(32);
  }

  return plaintext.toString('utf8');
}

function readLoomyCookie(dataDir, profile) {
  const cookiesPath = path.join(dataDir, 'Partitions', 'loomy-auth', 'Network', 'Cookies');
  if (!fs.existsSync(cookiesPath)) {
    fail(`找不到 Loomy 登录数据：${cookiesPath}\n请先打开 Loomy 并登录，再运行本工具。`);
  }

  const localStatePath = path.join(dataDir, 'Local State');
  let localState;
  try {
    localState = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
  } catch (error) {
    fail(`无法读取 Loomy 的 Local State（${localStatePath}）: ${error.message}`);
  }

  const encryptedKey = localState?.os_crypt?.encrypted_key;
  if (typeof encryptedKey !== 'string' || !encryptedKey) {
    fail('Loomy 的 Local State 中没有可用的 os_crypt.encrypted_key。');
  }

  const keyBlob = Buffer.from(encryptedKey, 'base64');
  if (keyBlob.subarray(0, 5).toString('ascii') !== 'DPAPI' || keyBlob.length <= 5) {
    fail('Loomy 的加密密钥格式不是 Windows DPAPI。');
  }

  const aesKey = unprotectDpapi(keyBlob.subarray(5));
  const db = new DatabaseSync(cookiesPath, { readOnly: true });

  try {
    const statement = db.prepare(
      `SELECT host_key, name, value, encrypted_value, CAST(expires_utc AS TEXT) AS expires_utc
       FROM cookies
       WHERE name = ?`,
    );
    const rows = statement.all(COOKIE_NAME);
    if (rows.length === 0) {
      fail('没有找到 Loomy 登录 Cookie，请先在 Loomy 中完成登录。');
    }

    const matchingRows = rows.filter((row) => {
      const rawHost = String(row.host_key || '').toLowerCase();
      const cookieHost = rawHost.replace(/^\./, '');
      return (
        profile.hostname === cookieHost ||
        profile.hostname.endsWith(`.${cookieHost}`) ||
        rawHost === profile.hostname
      );
    });
    const row = matchingRows[0] || rows[0];

    const expiresText = String(row.expires_utc ?? '0');
    if (expiresText !== '0') {
      const expiresMs = Number(BigInt(expiresText) / 1000n - CHROME_EPOCH_OFFSET_MS);
      if (Number.isFinite(expiresMs) && expiresMs > 0 && expiresMs <= Date.now()) {
        fail(
          `Loomy 登录 Cookie 已过期（${new Date(expiresMs).toISOString()}）。` +
            '请打开 Loomy 重新登录后再运行。',
        );
      }
    }

    const encrypted = Buffer.from(row.encrypted_value ?? []);
    const value = encrypted.length > 0
      ? decryptV10Cookie(encrypted, aesKey, String(row.host_key))
      : String(row.value ?? '');
    if (!value) {
      fail('解密后的 Loomy 登录 Cookie 为空。');
    }

    return {
      hostKey: String(row.host_key),
      header: `${COOKIE_NAME}=${value}`,
    };
  } finally {
    db.close();
  }
}

async function workspaceRequest({
  baseUrl,
  cookieHeader,
  endpoint,
  method = 'GET',
  body,
  verificationId,
}) {
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Cookie: cookieHeader,
    Origin: baseUrl,
    Referer: `${baseUrl}/`,
    'User-Agent': USER_AGENT,
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (verificationId) {
    headers[VERIFICATION_HEADER] = verificationId;
  }

  let response;
  try {
    response = await fetch(`${baseUrl}/api/workspace/${endpoint}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    fail(`请求 Loomy API 失败: ${error.message}`);
  }

  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new LoomyError(
      `Loomy API 返回了非 JSON 响应（HTTP ${response.status}）。`,
      { status: response.status, payload: text.slice(0, 200) },
    );
  }

  const code = payload?.error?.code ?? payload?.code;
  const message =
    payload?.error?.message ??
    payload?.message ??
    (response.ok ? '' : `HTTP ${response.status}`);

  if (!response.ok || payload?.success === false) {
    if (code === 'FREE_REWARD_VERIFICATION_REQUIRED') {
      throw new RewardVerificationRequiredError(
        message || '领取奖励需要完成安全验证。',
        { code, status: response.status, payload },
      );
    }
    if (response.status === 401) {
      throw new LoomyError(
        'Loomy 登录态已失效，请在 Loomy 主窗口中重新登录后再运行。',
        { code, status: response.status, payload },
      );
    }
    throw new LoomyError(
      message || `Loomy API 请求失败（HTTP ${response.status}）。`,
      { code, status: response.status, payload },
    );
  }

  return payload;
}

function pickPoints(data) {
  return {
    permanent: data?.permanent ?? null,
    daily: data?.daily ?? null,
  };
}

function subtractPoints(after, before) {
  const subtract = (a, b) =>
    typeof a === 'number' && typeof b === 'number' ? a - b : null;
  return {
    permanent: subtract(after?.permanent, before?.permanent),
    daily: subtract(after?.daily, before?.daily),
  };
}

function businessDateInShanghai() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function formatShanghaiTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

async function checkInLoomy({ dataDir, claim = false } = {}) {
  const resolvedDataDir = resolveDataDir(dataDir);
  const profile = readProfile(resolvedDataDir);
  const cookie = readLoomyCookie(resolvedDataDir, profile);

  const summaryPayload = await workspaceRequest({
    baseUrl: profile.serviceUrl,
    cookieHeader: cookie.header,
    endpoint: 'auth/points-summary',
  });
  const before = summaryPayload?.data ?? {};
  const pointsBefore = pickPoints(before);
  let dailyCheckIn = before.dailyCheckIn ?? null;
  const result = {
    app: 'loomy',
    action: claim ? 'checking' : 'status-only',
    businessDate: dailyCheckIn?.businessDate ?? businessDateInShanghai(),
    dailyCheckIn,
    pointsBefore,
    pointsAfter: null,
    pointsDelta: null,
    claimResponse: null,
    verificationRequired: null,
  };

  if (!claim) {
    return result;
  }

  if (!dailyCheckIn) {
    result.action = 'no-daily-checkin';
    return result;
  }

  if (dailyCheckIn.status === 'claimed') {
    result.action = 'already-claimed';
    return result;
  }

  if (dailyCheckIn.status === 'inactive') {
    result.action = 'inactive';
    return result;
  }

  if (dailyCheckIn.status !== 'available') {
    result.action = `unknown-status:${dailyCheckIn.status}`;
    return result;
  }

  try {
    const claimPayload = await workspaceRequest({
      baseUrl: profile.serviceUrl,
      cookieHeader: cookie.header,
      endpoint: 'points/daily-check-in',
      method: 'POST',
      body: {
        businessDate: dailyCheckIn.businessDate ?? businessDateInShanghai(),
      },
    });
    result.claimResponse = claimPayload?.data ?? claimPayload;

    const afterPayload = await workspaceRequest({
      baseUrl: profile.serviceUrl,
      cookieHeader: cookie.header,
      endpoint: 'auth/points-summary',
    });
    const after = afterPayload?.data ?? {};
    result.pointsAfter = pickPoints(after);
    result.pointsDelta = subtractPoints(result.pointsAfter, pointsBefore);
    dailyCheckIn = after.dailyCheckIn ?? { ...dailyCheckIn, status: 'claimed' };
    result.dailyCheckIn = dailyCheckIn;
    result.businessDate = dailyCheckIn?.businessDate ?? result.businessDate;
    result.action = 'claimed';
  } catch (error) {
    if (error instanceof RewardVerificationRequiredError) {
      result.action = 'verification-required';
      result.verificationRequired =
        error.payload?.rewardVerification ??
        error.payload?.data?.rewardVerification ??
        null;
      return result;
    }
    throw error;
  }

  return result;
}

function printHelp() {
  console.log(`Loomy 静默签到 PoC

用法:
  node loomy-checkin.mjs [--claim] [--json] [--data-dir <path>]

选项:
  --claim      今日可签到时自动领取；已签到则不会重复请求领取接口
  --json       输出 JSON（便于接入脚本）
  --data-dir   指定 Loomy 用户数据目录，默认 %USERPROFILE%\\.loomy
  -h, --help   显示帮助

说明:
  工具只读取本机已登录 Loomy 的登录态，不需要启动 Loomy，也不会保存密码。
  如服务端要求安全验证，工具不会绕过；请按提示在 Loomy 窗口中手动完成。
`);
}

function printHuman(result) {
  const state = result.dailyCheckIn;
  const statusLabels = {
    available: '今日可签到',
    claimed: '今日已签到',
    inactive: '签到未启用',
  };

  console.log('Loomy 每日签到');
  if (state) {
    console.log(`状态：${statusLabels[state.status] ?? state.status}（${state.status}）`);
    console.log(`业务日期：${state.businessDate ?? result.businessDate}`);
    if (typeof state.amount === 'number') {
      console.log(`签到奖励：${state.amount}`);
    }
    if (state.resetsAt) {
      console.log(`下次重置：${formatShanghaiTime(state.resetsAt)}（北京时间）`);
    }
  } else {
    console.log('状态：未返回每日签到信息');
  }

  if (result.pointsBefore) {
    console.log(
      `积分：permanent ${result.pointsBefore.permanent ?? '-'} / daily ${result.pointsBefore.daily ?? '-'}`,
    );
  }
  if (result.pointsAfter) {
    console.log(
      `领取后：permanent ${result.pointsAfter.permanent ?? '-'} / daily ${result.pointsAfter.daily ?? '-'}`,
    );
  }
  if (result.pointsDelta) {
    console.log(
      `积分变化：permanent ${result.pointsDelta.permanent ?? '-'} / daily ${result.pointsDelta.daily ?? '-'}`,
    );
  }

  const actionMessages = {
    'status-only': '结果：仅查询，未执行领取（可加 --claim 自动领取）。',
    'already-claimed': '结果：今日已签到，无需重复领取。',
    claimed: '结果：领取请求已成功完成。',
    inactive: '结果：当前账号的每日签到未启用。',
    'no-daily-checkin': '结果：接口未返回每日签到信息，可能当前是团队账号或活动未开放。',
    'verification-required':
      '结果：Loomy 要求安全验证，自动领取未完成；请在 Loomy 主窗口中完成验证/领取。',
  };
  console.log(actionMessages[result.action] ?? `结果：${result.action}`);
  if (result.verificationRequired?.expiresAt) {
    console.log(`验证有效期至：${formatShanghaiTime(result.verificationRequired.expiresAt)}（北京时间）`);
  }
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        claim: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        'data-dir': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    fail(error.message);
  }

  if (values.help) {
    printHelp();
    return;
  }

  const result = await checkInLoomy({
    claim: values.claim,
    dataDir: values['data-dir'],
  });

  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHuman(result);
  }

  if (result.action === 'verification-required') {
    process.exitCode = 2;
  }
}

main().catch((error) => {
  if (error instanceof LoomyError) {
    console.error(`错误：${error.message}`);
    if (error.code) {
      console.error(`错误代码：${error.code}`);
    }
    process.exitCode = 1;
    return;
  }
  console.error(error);
  process.exitCode = 1;
});
