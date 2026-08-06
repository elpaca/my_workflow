# @myworkflow/bilibili-sdk

Bilibili API 的 TypeScript SDK（独立模块），仿 [bilibili-api-dev](https://github.com/Nemo2011/bilibili-api) 的 `user.py` / `video.py` / `ass.py` 逻辑，用 TS 重写了核心部分。

**不依赖任何 npm 运行时包**——仅用 Node 18+ 全局 `fetch` + `node:crypto` + `node:sqlite`。

## 功能

| 模块 | 说明 |
|---|---|
| `Credential` | 登录态 cookie 容器，支持从 cookie 字符串解析 |
| WBI 签名 | `wbi.ts`：nav 取 img/sub key → 派生 mixin_key → `w_rid` 签名（自动缓存 + -403 重试） |
| AV↔BV | `avbv.ts`：aid/bvid 互转 |
| `User` | 搜索用户、获取用户信息、列出投稿视频（按发布时间/播放量/收藏排序） |
| `Video` | 获取视频信息/cid、获取字幕列表、拉取字幕内容 |
| `ass.ts` | 字幕 JSON → ASS / SRT / JSON 文本转换 |
| `chrome_cookies.ts` | 直接从本地 Chrome 提取 bilibili cookie（macOS，解密 v10） |

## 安装

```bash
# 在仓库内
cd bilibili-sdk && npm install && npm run build
# 产出 dist/
```

## 快速开始

```ts
import { BilibiliClient, getBilibiliCredentialFromChrome } from "@myworkflow/bilibili-sdk";

// 1. 从本地 Chrome 自动提取登录 cookie（macOS）
const cred = getBilibiliCredentialFromChrome();

// 2. 或手动构造
// const cred = new Credential({ sessdata: "...", bili_jct: "..." });

const client = new BilibiliClient(cred);

// 搜索用户
const { users } = await client.searchUsers("某UP主");

// 用户信息 + 投稿
const user = client.user(382477892);
const info = await user.getInfo();              // { name, face, sign, level, ... }
const vids = await user.getVideos({             // 投稿列表
  pn: 1, ps: 30, order: "pubdate",              // pubdate | click | stow
});
// vids.videos[i] = { bvid, title, created, play, length, ... }
// vids.total = 总数

// 字幕
const video = client.video("BV1xx...");
const { subtitles } = await video.getSubtitles();   // [{ lan, lan_doc, subtitle_url }]
const content = await video.fetchSubtitleContent(subtitles[0].subtitle_url);
// content.body = [{ from, to, content }, ...]

// 转换格式
import { toAss, toSrt } from "@myworkflow/bilibili-sdk";
const ass = toAss(content.body);   // ASS 字幕文本
```

## 字幕语言偏好

`pickSubtitle(subtitles)` 按以下优先级自动选择：`ai-zh`（中文 AI）> `zh-CN` > `zh-Hans` > 任意 `zh*` > 首条。
`downloadSubtitle(video)` 一键完成「选语言 + 拉内容」。

## 从 Chrome 提取 cookie（macOS）

Chrome 把 cookie 存在 SQLite（`Default/Cookies`），值用 AES-128-CBC 加密，
密钥由 Keychain「Chrome Safe Storage」密码经 PBKDF2 派生。v10 解密后前 32 字节为 SHA256 哈希，其余为真实值。

```ts
import { getBilibiliCredentialFromChrome } from "@myworkflow/bilibili-sdk";
const cred = getBilibiliCredentialFromChrome();   // 可能触发系统授权弹窗
```

> 首次调用 `security find-generic-password` 时 macOS 会弹窗询问是否允许读取 Keychain，点「始终允许」后续不再提示。

## 设计说明

- **单线程友好**：WBI mixin_key 缓存 + 并发去重（同一时刻只发一次 nav 请求）。
- **-403 重试**：WBI 端点返回 -403 时清空 mixin_key 缓存重试（最多 3 次）。
- **dm 指纹**：对 `arc/search`、`acc/info`、`player/v2` 注入静态 dm 参数（浏览器指纹派生）。
- **严格类型**：`strict` + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`。
- 输出 CommonJS（`dist/`），供 Electron 主进程 `require`。

## 不在范围内

- 视频下载（仅字幕）
- 登录流程（cookie 由外部提供/从浏览器提取）
- 直播、弹幕、动态等其它模块
