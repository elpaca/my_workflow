/**
 * credential.ts - bilibili 登录凭据。
 *
 * 仿 Python bilibili-api 的 Credential：持有 cookie，提供 get_cookies()。
 * 仅做存储 + 序列化，不做网络刷新（buvid/ticket 自动获取留给上层）。
 */

import type { CredentialLike } from "./types";

export class Credential implements CredentialLike {
  sessdata?: string;
  bili_jct?: string;
  dedeuserid?: string;
  buvid3?: string;
  buvid4?: string;
  buvid_fp?: string;
  bili_ticket?: string;

  constructor(init: CredentialLike = {}) {
    if (init.sessdata) this.sessdata = init.sessdata;
    if (init.bili_jct) this.bili_jct = init.bili_jct;
    if (init.dedeuserid) this.dedeuserid = init.dedeuserid;
    if (init.buvid3) this.buvid3 = init.buvid3;
    if (init.buvid4) this.buvid4 = init.buvid4;
    if (init.buvid_fp) this.buvid_fp = init.buvid_fp;
    if (init.bili_ticket) this.bili_ticket = init.bili_ticket;
  }

  /** 是否为空凭据（无任何 cookie）。 */
  isEmpty(): boolean {
    return !this.sessdata && !this.bili_jct && !this.dedeuserid;
  }

  /** 是否有 sessdata（获取 AI 字幕必需）。 */
  hasSessdata(): boolean {
    return !!this.sessdata;
  }

  /** 序列化为 Cookie 头字符串（k=v; k=v）。 */
  toCookieString(): string {
    const pairs: string[] = [];
    if (this.sessdata) pairs.push(`SESSDATA=${this.sessdata}`);
    if (this.bili_jct) pairs.push(`bili_jct=${this.bili_jct}`);
    if (this.dedeuserid) pairs.push(`DedeUserID=${this.dedeuserid}`);
    if (this.buvid3) pairs.push(`buvid3=${this.buvid3}`);
    if (this.buvid4) pairs.push(`buvid4=${this.buvid4}`);
    if (this.buvid_fp) pairs.push(`buvid_fp=${this.buvid_fp}`);
    if (this.bili_ticket) pairs.push(`bili_ticket=${this.bili_ticket}`);
    return pairs.join("; ");
  }

  /** 从 cookie 字符串解析（支持 "k=v; k=v" 或浏览器复制的整段 cookie）。 */
  static fromCookieString(raw: string): Credential {
    const cred = new Credential();
    if (!raw) return cred;
    // 按 ; 或 , 分割，取 k=v
    const parts = raw.split(/[;,]/);
    for (const part of parts) {
      const idx = part.indexOf("=");
      if (idx < 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (!k || !v) continue;
      switch (k) {
        case "SESSDATA":
          cred.sessdata = v;
          break;
        case "bili_jct":
          cred.bili_jct = v;
          break;
        case "DedeUserID":
          cred.dedeuserid = v;
          break;
        case "buvid3":
          cred.buvid3 = v;
          break;
        case "buvid4":
          cred.buvid4 = v;
          break;
        case "buvid_fp":
          cred.buvid_fp = v;
          break;
        case "bili_ticket":
          cred.bili_ticket = v;
          break;
      }
    }
    return cred;
  }

  toJSON(): CredentialLike {
    return {
      ...(this.sessdata ? { sessdata: this.sessdata } : {}),
      ...(this.bili_jct ? { bili_jct: this.bili_jct } : {}),
      ...(this.dedeuserid ? { dedeuserid: this.dedeuserid } : {}),
      ...(this.buvid3 ? { buvid3: this.buvid3 } : {}),
      ...(this.buvid4 ? { buvid4: this.buvid4 } : {}),
      ...(this.buvid_fp ? { buvid_fp: this.buvid_fp } : {}),
      ...(this.bili_ticket ? { bili_ticket: this.bili_ticket } : {}),
    };
  }
}
