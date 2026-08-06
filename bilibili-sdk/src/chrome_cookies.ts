/**
 * chrome_cookies.ts - 从本地 Chrome 浏览器提取 bilibili cookie（macOS）。
 *
 * Chrome 在 macOS 上把 cookie 存于 SQLite（Default/Cookies），值用
 * AES-128-CBC 加密，密钥由 Keychain 的「Chrome Safe Storage」密码经
 * PBKDF2-HMAC-SHA1(salt='saltysalt', iter=1003, dkLen=16) 派生。
 * v10 加密值解密后前 32 字节为 SHA256 哈希，其余为真实 cookie 值。
 *
 * 仅供 Electron 主进程（Node）使用：依赖 node:sqlite / node:crypto /
 * node:child_process（调 security 取 Keychain 密码）。
 */

import { DatabaseSync } from "node:sqlite";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { copyFileSync, existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { Credential } from "./credential";

/** Chrome 用户数据根目录（macOS）。 */
function chromeUserDataDir(): string {
  return join(
    process.env["HOME"] ?? "",
    "Library/Application Support/Google/Chrome",
  );
}

/** 从 Keychain 取 Chrome Safe Storage 密码。可能触发系统授权弹窗。 */
function getSafeStoragePassword(): string {
  return execSync("security find-generic-password -wa Chrome", {
    encoding: "utf8",
  }).trim();
}

/** 派生 AES-128 密钥。 */
function deriveKey(password: string): Buffer {
  return pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
}

/** 解密单个 v10/v11 加密值。 */
function decryptValue(enc: Uint8Array, key: Buffer): string | null {
  const buf = Buffer.from(enc);
  const prefix = buf.subarray(0, 3).toString("utf8");
  if (prefix !== "v10" && prefix !== "v11") return null;
  const iv = Buffer.alloc(16, 0x20);
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, iv);
    let dec = Buffer.concat([decipher.update(buf.subarray(3)), decipher.final()]);
    // v10：前 32 字节是 SHA256 哈希，其余是真实值
    if (dec.length > 32) dec = dec.subarray(32);
    return dec.toString("utf8");
  } catch {
    return null;
  }
}

export interface ChromeCookieOptions {
  /** Chrome profile 名（默认 Default）。 */
  profile?: string;
  /** 域名过滤（默认 bilibili）。 */
  domain?: string;
}

/**
 * 从本地 Chrome 提取指定域名的全部 cookie（明文 k=v 字典）。
 * @throws 若 Chrome 未安装 / 无该 profile / Keychain 取密钥失败
 */
export function getChromeCookies(opts: ChromeCookieOptions = {}): Record<
  string,
  string
> {
  const profile = opts.profile ?? "Default";
  const domain = opts.domain ?? "bilibili.com";
  const dbPath = join(chromeUserDataDir(), profile, "Cookies");
  if (!existsSync(dbPath)) {
    throw new Error(`Chrome cookie 数据库不存在: ${dbPath}`);
  }
  // 拷贝到临时文件（Chrome 运行时会锁库）
  const tmpDb = join(tmpdir(), `chrome_cookies_${Date.now()}.db`);
  copyFileSync(dbPath, tmpDb);

  let cookies: Record<string, string> = {};
  try {
    const password = getSafeStoragePassword();
    const key = deriveKey(password);
    const db = new DatabaseSync(tmpDb, { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT name, encrypted_value FROM cookies WHERE host_key LIKE ?`,
        )
        .all(`%${domain}%`) as { name: string; encrypted_value: Uint8Array }[];
      for (const row of rows) {
        const value = decryptValue(row.encrypted_value, key);
        if (value !== null) cookies[row.name] = value;
      }
    } finally {
      db.close();
    }
  } finally {
    unlinkSync(tmpDb);
  }
  return cookies;
}

/**
 * 便捷：从 Chrome 提取 bilibili 登录 cookie 并构造 Credential。
 * 取 .bilibili.com 下的 SESSDATA / bili_jct / DedeUserID / buvid3 / buvid4。
 */
export function getBilibiliCredentialFromChrome(
  opts: { profile?: string } = {},
): Credential {
  const cookies = getChromeCookies({
    ...(opts.profile ? { profile: opts.profile } : {}),
    domain: "bilibili.com",
  });
  const init: {
    sessdata?: string;
    bili_jct?: string;
    dedeuserid?: string;
    buvid3?: string;
    buvid4?: string;
    buvid_fp?: string;
  } = {};
  if (cookies["SESSDATA"]) init.sessdata = cookies["SESSDATA"];
  if (cookies["bili_jct"]) init.bili_jct = cookies["bili_jct"];
  if (cookies["DedeUserID"]) init.dedeuserid = cookies["DedeUserID"];
  if (cookies["buvid3"]) init.buvid3 = cookies["buvid3"];
  if (cookies["buvid4"]) init.buvid4 = cookies["buvid4"];
  if (cookies["buvid_fp"]) init.buvid_fp = cookies["buvid_fp"];
  return new Credential(init);
}
