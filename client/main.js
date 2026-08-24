/**
 * main.js - Electron 主进程
 *
 * 职责：
 *   1. 探测服务器（GET /api/health），失败则拉起服务器，轮询最多 30s。
 *      - 开发模式：`uv run --project ../server python -m app`（依赖源码目录）。
 *      - 打包模式：直接运行随 app 分发的 Python（Resources/server-dist，
 *        依赖经 PYTHONPATH 注入），用户无需安装 uv/Python。
 *   2. 记录是否由本进程拉起服务器；退出时回收（仅本进程拉起的才 kill）。
 *   3. 创建 BrowserWindow；代理渲染层的 HTTP / SSE 请求（规避 CORS、
 *      mixed-content、EventSource 限制）。
 *   4. 托盘常驻：关闭窗口 = 隐藏到托盘后台运行（服务端保持在线），
 *      托盘菜单 / Dock 点击可唤起窗口；单实例锁防重复启动。
 *   5. 按开发/生产加载渲染层（dev: Vite dev server @ 5173；prod: dist/renderer），
 *      并在 onHeadersReceived 动态注入 CSP（dev 放开 ws 以支持 HMR）。
 */

const { app, BrowserWindow, Menu, Tray, nativeImage, dialog, ipcMain, shell, session, nativeTheme } = require("electron");
const path = require("node:path");
const http = require("node:http");
const fs = require("node:fs");
const { spawn, spawnSync } = require("node:child_process");

// bilibili SDK（CommonJS，与主进程同构）
const bili = require("@myworkflow/bilibili-sdk");

const SERVER_HOST = process.env.MY_WORKFLOW_HOST || "127.0.0.1";
const SERVER_PORT = parseInt(process.env.MY_WORKFLOW_PORT || "8765", 10);
const BASE_URL = `http://${SERVER_HOST}:${SERVER_PORT}`;

// Dev mode: `electron . --dev` -> 加载 Vite dev server，保留服务器跨重启
const DEV = process.argv.includes("--dev");
const DEV_SERVER_URL = "http://127.0.0.1:5173";

// ---------------------------------------------------------------------------
// 运行模式与服务器位置
// ---------------------------------------------------------------------------

// 打包后的 app（electron-builder）：服务端随 app 分发于
//   MyWorkflow.app/Contents/Resources/server-dist/
//     ├─ python/          可重定位 CPython 3.12（uv 的 python-build-standalone）
//     ├─ site-packages/   服务端依赖（构建时 uv pip install --target）
//     └─ app/             服务端源码（`python -m app` 直接运行，cwd 即此目录）
// 开发模式：源码仓库的 ../server，经 `uv run` 拉起。
const IS_PACKAGED = app.isPackaged;
const SERVER_DIST_DIR = IS_PACKAGED ? path.join(process.resourcesPath, "server-dist") : null;
const DEV_SERVER_DIR = path.resolve(__dirname, "..", "server");

// 运行时根（与服务端一致：MY_WORKFLOW_HOME 或 ~/.my_workflow）
const MW_HOME = process.env.MY_WORKFLOW_HOME || path.join(require("node:os").homedir(), ".my_workflow");

let mainWindow = null;
let serverProc = null;
let serverStartedByUs = false;
// 服务器连接状态（驱动菜单栏/托盘状态项标签；由 probeServer 轮询更新）。
let serverRunning = false;
// 托盘句柄与真正退出标记：关窗默认隐藏到托盘，置 true 后放行 close
let tray = null;
let isQuitting = false;

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

function httpGet(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      `${BASE_URL}${urlPath}`,
      { timeout: 2000 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`status ${res.statusCode}`));
        }
        res.setEncoding("utf8");
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve(body));
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
  });
}

async function probeServer() {
  try {
    await httpGet("/api/health");
    return true;
  } catch {
    return false;
  }
}

function spawnServer() {
  if (IS_PACKAGED) {
    // 打包模式：直接运行随 app 分发的 Python，依赖经 PYTHONPATH 注入。
    // （服务端派生工作流子进程时会主动剥离 PYTHONPATH，不会污染用户环境）
    const pythonBin = path.join(SERVER_DIST_DIR, "python", "bin", "python3.12");
    console.log(`[main] launching bundled server: ${pythonBin} -m app`);
    const env = {
      ...process.env,
      MY_WORKFLOW_HOST: SERVER_HOST,
      MY_WORKFLOW_PORT: String(SERVER_PORT),
      PYTHONPATH: path.join(SERVER_DIST_DIR, "site-packages"),
    };
    delete env.PYTHONHOME; // 用户终端可能残留，会破坏独立 Python 的路径定位
    serverProc = spawn(pythonBin, ["-m", "app"], {
      cwd: SERVER_DIST_DIR,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
  } else {
    const uv = findUv();
    console.log(`[main] launching server: uv run --project ${DEV_SERVER_DIR} python -m app`);
    serverProc = spawn(
      uv,
      ["run", "--project", DEV_SERVER_DIR, "python", "-m", "app"],
      {
        cwd: DEV_SERVER_DIR,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, MY_WORKFLOW_HOST: SERVER_HOST, MY_WORKFLOW_PORT: String(SERVER_PORT) },
      }
    );
  }
  serverProc.stdout.on("data", onServerOutput);
  serverProc.stderr.on("data", onServerOutput);
  serverProc.on("exit", (code) => {
    console.log(`[main] server process exited with code ${code}`);
    serverProc = null;
  });
  serverStartedByUs = true;
}

/**
 * 服务端 stdout/stderr：转发到主进程 stderr；打包模式下追加落盘
 * （~/.my_workflow/logs/server-stdout.log），便于无控制台时排查问题。
 */
function onServerOutput(data) {
  process.stderr.write(`[server] ${data}`);
  if (IS_PACKAGED) {
    try {
      const logsDir = path.join(MW_HOME, "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      fs.appendFileSync(path.join(logsDir, "server-stdout.log"), data);
    } catch {
      /* 落盘失败不影响运行 */
    }
  }
}

function findUv() {
  // uv is typically at ~/.local/bin/uv; ensure it's on PATH
  const { homedir } = require("node:os");
  const extraPaths = [
    path.join(homedir(), ".local", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
  ];
  const envPath = extraPaths.join(":") + ":" + (process.env.PATH || "");
  const which = require("child_process").spawnSync("which", ["uv"], {
    env: { ...process.env, PATH: envPath },
  });
  if (which.status === 0 && which.stdout.toString().trim()) {
    return which.stdout.toString().trim();
  }
  // fallback
  return "uv";
}

/**
 * Restart the server: stop the old process (spawned by us or external) then
 * spawn a fresh one and wait for health. Reused by the IPC handler and the
 * menu bar「重启服务器」item.
 */
async function restartServer() {
  try {
    console.log("[main] restarting server...");
    await stopServer();
    spawnServer();
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      if (await probeServer()) {
        console.log("[main] server restarted");
        return { running: true };
      }
    }
    return { running: false, error: "服务器启动超时（30s）" };
  } catch (err) {
    return { running: false, error: String(err?.message || err) };
  }
}

/**
 * 菜单栏「重启服务器」：发 started 给渲染层抑制断连误报，重启完发 result。
 */
async function restartFromMenu() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("server:restart-started");
  }
  const res = await restartServer();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("server:restart-result", res);
  }
}

async function ensureServer() {
  if (await probeServer()) {
    console.log("[main] server already running");
    return;
  }
  console.log("[main] server not running, launching...");
  spawnServer();
  // poll up to 30s
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await probeServer()) {
      console.log("[main] server is up");
      return;
    }
  }
  throw new Error("Server failed to start within 30s");
}

/**
 * Stop the server: kill the process we spawned, then kill anything still
 * LISTENing on the port (covers a server started manually outside the app).
 */
async function stopServer() {
  if (serverProc) {
    try { serverProc.kill(); } catch {}
    const deadline = Date.now() + 5000;
    while (serverProc && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    serverProc = null;
    serverStartedByUs = false;
  }
  // Kill any process still LISTENing on SERVER_PORT (e.g. a server started
  // manually via `uv run python -m app`). `-sTCP:LISTEN` avoids matching
  // this Electron process's own outbound connections to the port.
  try {
    const res = spawnSync("lsof", ["-ti", `tcp:${SERVER_PORT}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
    });
    if (res.status === 0 && res.stdout.trim()) {
      const pids = [
        ...new Set(res.stdout.trim().split("\n").map((s) => s.trim()).filter(Boolean)),
      ];
      for (const pid of pids) {
        const n = Number(pid);
        if (n && n !== process.pid) {
          try { process.kill(n, "SIGTERM"); } catch {}
        }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch {
    /* lsof unavailable; best effort */
  }
}

// ---------------------------------------------------------------------------
// HTTP proxy (for renderer)
// ---------------------------------------------------------------------------

function proxyRequest(method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      `${BASE_URL}${urlPath}`,
      { method, headers: reqHeaders, timeout: 30000 },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let data = raw;
          try {
            data = JSON.parse(raw);
          } catch {
            /* keep raw */
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, data });
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("request timeout")));
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * SSE proxy: opens a long-lived request to the server and forwards each
 * event to the renderer via webContents.send. Returns a controller with
 * a stop() method.
 */
function proxySSE(urlPath, channel, webContents) {
  const req = http.request(`${BASE_URL}${urlPath}`, { method: "GET" }, (res) => {
    res.setEncoding("utf8");
    let buffer = "";
    res.on("data", (chunk) => {
      buffer += chunk;
      // SSE events separated by blank lines
      let idx;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const eventBlock = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const lines = eventBlock.split("\n");
        let eventType = "message";
        const dataLines = [];
        for (const line of lines) {
          if (line.startsWith("event:")) eventType = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (!webContents.isDestroyed()) {
          webContents.send(channel, { event: eventType, data: dataLines.join("\n") });
        }
        if (eventType === "done") {
          req.destroy();
        }
      }
    });
    res.on("end", () => {
      if (!webContents.isDestroyed()) webContents.send(`${channel}:end`, {});
    });
  });
  req.on("error", (err) => {
    if (!webContents.isDestroyed()) webContents.send(`${channel}:error`, { message: String(err) });
  });
  req.end();
  return { stop: () => req.destroy() };
}

// ---------------------------------------------------------------------------
// CSP
// ---------------------------------------------------------------------------

/**
 * 动态注入 CSP。
 * - 生产：严格，default-src 'self'，允许 unsafe-inline 样式（React 运行时样式）。
 * - 开发：额外放开 ws://127.0.0.1:5173 与其 http，以支持 Vite HMR。
 */
function installCsp() {
  // img-src 放开 bilibili CDN（头像/封面在 *.hdslb.com，API 返回的 pic 有时是 http://）；
  // data: 供占位图。
  const imgSrc =
    "img-src 'self' data: http://*.hdslb.com https://*.hdslb.com http://*.bilibili.com https://*.bilibili.com;";
  const devCsp =
    "default-src 'self'; " +
    "style-src 'self' 'unsafe-inline'; " +
    "script-src 'self' 'unsafe-inline'; " + // Vite dev 用 inline / eval 模块
    `connect-src 'self' ws://127.0.0.1:5173 http://127.0.0.1:5173; ` +
    imgSrc;
  const prodCsp =
    "default-src 'self'; style-src 'self' 'unsafe-inline'; " + imgSrc;
  const csp = DEV ? devCsp : prodCsp;
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [csp],
      },
    });
  });

  // bilibili CDN 图片防盗链：注入 Referer: https://www.bilibili.com/
  // （Electron 从 file:// 加载时默认无 Referer，部分 CDN 可能拒；实测 hdslb 不拒，但保险起见注入）
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ["http://*.hdslb.com/*", "https://*.hdslb.com/*", "http://*.bilibili.com/*", "https://*.bilibili.com/*"] },
    (details, callback) => {
      callback({
        requestHeaders: { ...details.requestHeaders, Referer: "https://www.bilibili.com/" },
      });
    },
  );
}

// ---------------------------------------------------------------------------
// Application menu
// ---------------------------------------------------------------------------

/**
 * 构建应用菜单。服务器重启从侧栏迁到此处；同时补齐编辑菜单（macOS 文本
 * 输入的快捷键需要它）与视图菜单。
 */
function buildMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    // App menu（仅 macOS；首项即应用菜单）
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: "about", label: `关于 ${app.name}` },
            { label: "设置…", accelerator: "Cmd+,", click: () => openSettings() },
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide", label: "隐藏" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit", label: "退出" },
          ],
        }]
      : []),
    // 服务器
    {
      label: "服务器",
      submenu: [
        // 第一项：连接状态（不可点击，仅展示，随轮询更新）。
        { label: serverStatusLabel(), enabled: false },
        { type: "separator" },
        {
          label: "重启服务器",
          click: () => restartFromMenu(),
        },
      ],
    },
    // 编辑（macOS 文本输入快捷键需要）
    {
      label: "编辑",
      submenu: [
        { role: "undo", label: "撤销" },
        { role: "redo", label: "重做" },
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "复制" },
        { role: "paste", label: "粘贴" },
        { role: "selectAll", label: "全选" },
      ],
    },
    // 视图
    {
      label: "视图",
      submenu: [
        { role: "reload", label: "重新加载" },
        { role: "forceReload", label: "强制重新加载" },
        { role: "toggleDevTools", label: "开发者工具" },
        { type: "separator" },
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
        { type: "separator" },
        { role: "togglefullscreen", label: "全屏" },
      ],
    },
    // 窗口
    {
      label: "窗口",
      submenu: [
        { role: "minimize", label: "最小化" },
        { role: "zoom", label: "缩放" },
        { type: "separator" },
        { role: "front", label: "全部置于顶层" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** 菜单栏状态项文案：🟢 已连接 / 🔴 未连接。 */
function serverStatusLabel() {
  return serverRunning ? "🟢 服务器已连接" : "🔴 服务器未连接";
}

/** 菜单栏「设置…」(Cmd+,)：通知渲染层切到设置板块。 */
function openSettings() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("menu:openSettings");
  }
}

/**
 * 周期性探测服务器，连接状态翻转时重建菜单/托盘更新状态项。
 * 菜单栏与托盘状态项由此驱动；渲染层的 toast 提示由 ServerConnectionMonitor 独立负责。
 */
function startStatusPoller() {
  setInterval(async () => {
    const up = await probeServer();
    if (up !== serverRunning) {
      serverRunning = up;
      buildMenu();
      refreshTrayMenu();
    }
  }, 5000);
}

// ---------------------------------------------------------------------------
// Tray（托盘常驻）
// ---------------------------------------------------------------------------

/**
 * 创建托盘图标。关闭窗口后 app 隐藏到托盘继续后台运行（服务端保持在线），
 * 经托盘菜单、点击图标或 Dock 恢复窗口；「退出」结束 app 与服务端。
 */
function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, "build", "trayTemplate.png"));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip("MyWorkflow");
  tray.setContextMenu(buildTrayMenu());
  // macOS：点击托盘图标直接唤起主窗口
  tray.on("click", () => showMainWindow());
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: serverStatusLabel(), enabled: false },
    { type: "separator" },
    { label: "显示主窗口", click: () => showMainWindow() },
    { label: "重启服务器", click: () => restartFromMenu() },
    { type: "separator" },
    { label: "退出 MyWorkflow", click: () => app.quit() },
  ]);
}

/** 连接状态变化时刷新托盘菜单（由 startStatusPoller 驱动）。 */
function refreshTrayMenu() {
  if (tray) tray.setContextMenu(buildTrayMenu());
}

/** 显示主窗口：已存在则 show+focus（托盘/Dock/二次启动唤起），否则新建。 */
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  mainWindow.show();
  mainWindow.focus();
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function createWindow() {
  const isMac = process.platform === "darwin";
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "MyWorkflow",
    // macOS 原生：traffic light 内嵌 + 侧栏毛玻璃材质；
    // 其它平台用默认标题栏 + 不透明背景色。
    titleBarStyle: isMac ? "hiddenInset" : "default",
    vibrancy: isMac ? "under-window" : undefined,
    backgroundColor: isMac
      ? undefined
      : nativeTheme.shouldUseDarkColors
        ? "#1c1c1e"
        : "#f5f5f7",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (DEV) {
    mainWindow.loadURL(DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, "dist", "renderer", "index.html"));
  }

  // open external links in browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  // 关窗 = 隐藏到托盘后台常驻；真正退出走 before-quit（Cmd+Q / 托盘「退出」）
  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

// 单实例锁：已运行时再次启动只聚焦既有窗口（托盘常驻场景下常见）
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());

  app.whenReady().then(async () => {
    installCsp();
    try {
      await ensureServer();
    } catch (err) {
      console.error("[main]", err.message);
      // 打包模式下用户看不到控制台，弹窗提示启动失败
      if (IS_PACKAGED) {
        dialog.showErrorBox("服务器启动失败", String(err?.message || err));
      }
    }
    serverRunning = await probeServer();
    buildMenu();
    createTray();
    startStatusPoller();
    createWindow();

    // 系统明暗切换时同步非 macOS 平台的窗口背景色；
    // macOS 下侧栏 vibrancy 与 CSS prefers-color-scheme 会自动跟随。
    nativeTheme.on("changed", () => {
      if (mainWindow && !mainWindow.isDestroyed() && process.platform !== "darwin") {
        mainWindow.setBackgroundColor(
          nativeTheme.shouldUseDarkColors ? "#1c1c1e" : "#f5f5f7",
        );
      }
    });

    // macOS：点击 Dock 图标时唤起主窗口
    app.on("activate", () => showMainWindow());
  });

  // 关闭全部窗口不退出：托盘常驻、服务端继续后台运行
  app.on("window-all-closed", () => {
    /* 后台常驻，不退出；退出请用 Cmd+Q 或托盘菜单 */
  });

  app.on("before-quit", () => {
    isQuitting = true;
    // Dev mode: keep server alive so client restarts are fast.
    if (DEV) {
      console.log("[main] dev mode: keeping server alive");
      return;
    }
    // 打包模式：服务端随 app 一同关闭（仅回收本进程拉起的；外部启动的不动）
    if (serverProc && serverStartedByUs) {
      console.log("[main] stopping server process on quit");
      serverProc.kill();
    }
  });

  // 兑底：主进程退出时确保服务端收到 SIGTERM（uvicorn 优雅关停）
  process.on("exit", () => {
    if (serverProc && serverStartedByUs) {
      try { serverProc.kill(); } catch {}
    }
  });
}

// ---------------------------------------------------------------------------
// IPC handlers
// ---------------------------------------------------------------------------

ipcMain.handle("api:request", async (_event, method, urlPath, body) => {
  try {
    return await proxyRequest(method, urlPath, body || null);
  } catch (err) {
    return { status: 0, error: String(err) };
  }
});

ipcMain.handle("api:serverStatus", async () => {
  return { running: await probeServer(), baseUrl: BASE_URL };
});

// Restart the server: stop the old process (spawned by us or external) then
// spawn a fresh one and wait for health. Used after editing server code so
// the new code takes effect without quitting the app.
ipcMain.handle("api:restartServer", async () => restartServer());

// SSE streaming: renderer subscribes, main forwards events
const sseControllers = new Map();
let sseSeq = 0;

ipcMain.handle("api:subscribeLogs", async (event, execId, stage, offset) => {
  const seq = ++sseSeq;
  const channel = `sse:logs:${seq}`;
  const wc = event.sender;
  let url = `/api/executions/${execId}/logs/stream`;
  const params = new URLSearchParams();
  if (stage) params.set("stage", stage);
  if (offset != null) params.set("offset", String(offset));
  const qs = params.toString();
  if (qs) url += `?${qs}`;
  const ctrl = proxySSE(url, channel, wc);
  sseControllers.set(seq, ctrl);
  // auto-cleanup when renderer asks to unsubscribe or window closes
  wc.once("destroyed", () => {
    ctrl.stop();
    sseControllers.delete(seq);
  });
  return { seq, channel };
});

ipcMain.handle("api:unsubscribeLogs", async (_event, seq) => {
  const ctrl = sseControllers.get(seq);
  if (ctrl) {
    ctrl.stop();
    sseControllers.delete(seq);
  }
});

// ---------------------------------------------------------------------------
// Shell: open workflow folder in Finder / VS Code
// ---------------------------------------------------------------------------

/** 在 Finder 中显示文件夹（macOS 用 shell.openPath；其它平台同样可用）。 */
ipcMain.handle("shell:openInFinder", async (_event, absPath) => {
  if (!absPath || typeof absPath !== "string") {
    return { ok: false, error: "路径为空" };
  }
  if (!fs.existsSync(absPath)) {
    return { ok: false, error: "路径不存在：" + absPath };
  }
  const result = await shell.openPath(absPath);
  if (result) {
    return { ok: false, error: result };
  }
  return { ok: true };
});

/**
 * 用 VS Code 打开文件夹。优先用 `code` 命令行；若不在 PATH 则回退到
 * `open -a "Visual Studio Code"`；再失败则回退到 Finder。
 */
ipcMain.handle("shell:openInVSCode", async (_event, absPath) => {
  if (!absPath || typeof absPath !== "string") {
    return { ok: false, error: "路径为空" };
  }
  if (!fs.existsSync(absPath)) {
    return { ok: false, error: "路径不存在：" + absPath };
  }
  const codePath = findExecutable("code");
  if (codePath) {
    try {
      const child = spawn(codePath, [absPath], { detached: true, stdio: "ignore" });
      child.unref();
      return { ok: true };
    } catch (e) {
      // 落到下面的 open -a 回退
    }
  }
  // macOS: open -a "Visual Studio Code"
  if (process.platform === "darwin") {
    try {
      const res = spawnSync("open", ["-a", "Visual Studio Code", absPath], {
        encoding: "utf8",
      });
      if (res.status === 0) return { ok: true };
      return { ok: false, error: res.stderr || "无法启动 Visual Studio Code" };
    } catch (e) {
      // 落到 Finder 回退
    }
  }
  // 回退：打开 Finder
  const result = await shell.openPath(absPath);
  return result ? { ok: false, error: result } : { ok: true };
});

/**
 * 在扩展 PATH（~/.local/bin、/usr/local/bin、/opt/homebrew/bin）中查找可执行文件。
 * 返回找到的绝对路径，找不到返回 null。
 */
function findExecutable(name) {
  const { homedir } = require("node:os");
  const extraPaths = [
    path.join(homedir(), ".local", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
  ];
  const envPath = extraPaths.join(":") + ":" + (process.env.PATH || "");
  const which = spawnSync("which", [name], {
    env: { ...process.env, PATH: envPath },
  });
  if (which.status === 0 && which.stdout.toString().trim()) {
    return which.stdout.toString().trim();
  }
  return null;
}

// ---------------------------------------------------------------------------
// Bilibili 集成（SDK 调用 + cookie / 收藏持久化）
// ---------------------------------------------------------------------------

const BILI_FILE = path.join(MW_HOME, "bilibili.json");
const BILI_SUBS_DIR = path.join(MW_HOME, "bilibili_subtitles");

/** 持久化数据：{ credential, favorites, source }。 */
function loadBiliData() {
  try {
    if (fs.existsSync(BILI_FILE)) {
      return JSON.parse(fs.readFileSync(BILI_FILE, "utf8"));
    }
  } catch (e) {
    console.error("[bili] 读取 bilibili.json 失败:", e.message);
  }
  return { credential: {}, favorites: [], source: "none" };
}

function saveBiliData(data) {
  try {
    fs.mkdirSync(MW_HOME, { recursive: true });
    fs.writeFileSync(BILI_FILE, JSON.stringify(data, null, 2), "utf8");
  } catch (e) {
    console.error("[bili] 写入 bilibili.json 失败:", e.message);
  }
}

/** 单例 BilibiliClient（凭据变更时重建）。 */
let biliClient = null;
function getBiliClient() {
  if (biliClient) return biliClient;
  const { credential } = loadBiliData();
  biliClient = new bili.BilibiliClient(credential || {});
  return biliClient;
}

function resetBiliClient() {
  biliClient = null;
}

// 字幕文件名非法字符
const BILI_FN_ILLEGAL = /[\\\/:*?"<>|\n\r\t]/g;
function sanitizeFn(s) {
  return (s || "").replace(BILI_FN_ILLEGAL, "_").trim().slice(0, 80) || "untitled";
}

/**
 * 规范化 bilibili 图片 URL：
 * - `//host/...`（协议相对）-> `https://host/...`
 * - `http://...` -> `https://...`（统一升 https，避免 mixed-content / CSP http 源）
 * 与 bilibili-sdk 的 normalizeBiliUrl 行为一致（SDK 层已做，此处为防御性兑底，
 * 兼容历史收藏等存量脏数据）。
 */
function fixImgUrl(url) {
  if (typeof url !== "string" || !url) return "";
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return "https://" + url.slice(7);
  return url;
}

// ---- IPC: cookie / 状态 ----

/** 返回 cookie 状态（脱敏）+ 收藏列表。 */
ipcMain.handle("bili:getStatus", async () => {
  const data = loadBiliData();
  const cred = data.credential || {};
  const hasCookie = !!(cred.sessdata);
  return {
    hasCookie,
    source: data.source || "none",
    // 脱敏展示：SESSDATA 只看前 8 位
    sessdataPreview: hasCookie ? String(cred.sessdata).slice(0, 8) + "…" : "",
    dedeuserid: cred.dedeuserid || "",
    favorites: (data.favorites || []).map((u) => ({
      ...u,
      face: fixImgUrl(u.face),
    })),
  };
});

/** 从本地 Chrome 导入 cookie（macOS）。 */
ipcMain.handle("bili:importChromeCookie", async () => {
  try {
    const cred = bili.getBilibiliCredentialFromChrome();
    if (!cred.hasSessdata()) {
      return { ok: false, error: "Chrome 中未找到 bilibili 的 SESSDATA cookie，请先在 Chrome 登录 bilibili.com" };
    }
    const data = loadBiliData();
    data.credential = cred.toJSON();
    data.source = "chrome";
    saveBiliData(data);
    resetBiliClient();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

/** 手动填 cookie（SESSDATA 为主，可选 bili_jct 等）。 */
ipcMain.handle("bili:setCookie", async (_event, cookieObj) => {
  try {
    const cred = new bili.Credential(cookieObj || {});
    if (!cred.hasSessdata()) {
      return { ok: false, error: "SESSDATA 不能为空" };
    }
    const data = loadBiliData();
    data.credential = cred.toJSON();
    data.source = "manual";
    saveBiliData(data);
    resetBiliClient();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

/** 清除 cookie。 */
ipcMain.handle("bili:clearCookie", async () => {
  const data = loadBiliData();
  data.credential = {};
  data.source = "none";
  saveBiliData(data);
  resetBiliClient();
  return { ok: true };
});

// ---- IPC: 收藏用户 ----

ipcMain.handle("bili:addFavorite", async (_event, user) => {
  const data = loadBiliData();
  if (!data.favorites) data.favorites = [];
  const exists = data.favorites.find((u) => u.mid === user.mid);
  if (!exists) {
    data.favorites.push({
      mid: user.mid,
      name: user.name,
      face: fixImgUrl(user.face),
      sign: user.sign || "",
    });
    saveBiliData(data);
  }
  return { ok: true, favorites: data.favorites };
});

ipcMain.handle("bili:removeFavorite", async (_event, mid) => {
  const data = loadBiliData();
  data.favorites = (data.favorites || []).filter((u) => u.mid !== mid);
  saveBiliData(data);
  return { ok: true, favorites: data.favorites };
});

// ---- IPC: bilibili API 调用 ----

/** 搜索用户。keyword 可为用户名或 uid（纯数字时直接查用户信息）。 */
ipcMain.handle("bili:searchUsers", async (_event, keyword) => {
  try {
    const client = getBiliClient();
    keyword = String(keyword || "").trim();
    if (!keyword) return { ok: true, users: [] };
    // 纯数字 -> 直接当 uid 查用户信息
    if (/^\d+$/.test(keyword)) {
      try {
        const info = await client.user(Number(keyword)).getInfo();
        return { ok: true, users: [{
          mid: info.mid,
          uname: info.name,
          usign: info.sign,
          upic: fixImgUrl(info.face),
          fans: 0,
          videos: 0,
          level: info.level,
        }] };
      } catch (e) {
 // uid 查询失败，回退搜索
      }
    }
    const res = await client.searchUsers(keyword);
    // 规范化头像 URL（搜索 API 返回的 upic 是 // 开头的 protocol-relative）
    const users = res.users.map((u) => ({ ...u, upic: fixImgUrl(u.upic) }));
    return { ok: true, users };
  } catch (e) {
    const msg = e && e.code === -101
      ? "未登录或 cookie 失效，请重新获取 cookie"
      : String((e && e.message) || e);
    return { ok: false, error: msg, code: e.code };
  }
});

/** 获取用户信息。 */
ipcMain.handle("bili:getUserInfo", async (_event, uid) => {
  try {
    const info = await getBiliClient().user(Number(uid)).getInfo();
    // 规范化头像 URL
    info.face = fixImgUrl(info.face);
    info.top_photo = fixImgUrl(info.top_photo);
    return { ok: true, info };
  } catch (e) {
    const msg = e && e.code === -101
      ? "未登录或 cookie 失效，请重新获取 cookie"
      : String((e && e.message) || e);
    return { ok: false, error: msg, code: e.code };
  }
});

/** 列出用户投稿视频。order: pubdate | click | stow。 */
ipcMain.handle("bili:getUserVideos", async (_event, uid, params) => {
  try {
    const p = params || {};
    const res = await getBiliClient().user(Number(uid)).getVideos({
      pn: p.pn || 1,
      ps: p.ps || 30,
      order: p.order || "pubdate",
    });
    // 规范化封面 URL（部分返回 // 开头）
    const videos = res.videos.map((v) => ({ ...v, pic: fixImgUrl(v.pic) }));
    return { ok: true, total: res.total, videos };
  } catch (e) {
    const msg = e && e.code === -101
      ? "未登录或 cookie 失效，请重新获取 cookie"
      : String((e && e.message) || e);
    return { ok: false, error: msg, code: e.code };
  }
});

/** 检测一批视频是否有字幕（不下载，仅查字幕列表）。 */
ipcMain.handle("bili:checkSubtitles", async (_event, bvids) => {
  const client = getBiliClient();
  const results = {};
  await Promise.all((bvids || []).map(async (bvid) => {
    try {
      const { subtitles } = await client.video(bvid).getSubtitles();
      results[bvid] = { hasSubtitle: subtitles.length > 0, count: subtitles.length, subtitles };
    } catch (e) {
      results[bvid] = { hasSubtitle: false, count: 0, error: String(e.message || e) };
    }
  }));
  return { ok: true, results };
});

/**
 * 获取登录用户的关注列表（关注了哪些 UP 主）。
 * orderType: "attention"=按关注时间倒序, "default"=最常访问（bilibili 互动频率排序）。
 */
ipcMain.handle("bili:getFollowings", async (_event, uid, params) => {
  try {
    const p = params || {};
    const res = await getBiliClient().user(Number(uid)).getFollowings({
      pn: p.pn || 1,
      ps: p.ps || 50,
      orderType: p.orderType || "default",
    });
    // 规范化头像 URL
    const list = res.list.map((f) => ({ ...f, face: fixImgUrl(f.face) }));
    return { ok: true, total: res.total, list };
  } catch (e) {
    const msg = e && e.code === -101
      ? "未登录或 cookie 失效，请重新获取 cookie"
      : String((e && e.message) || e);
    return { ok: false, error: msg, code: e.code };
  }
});

/**
 * 下载单个视频的字幕并保存为文件。批量与单条共用，保证错误隔离。
 * 默认选中文 / AI 中文字幕。
 * 返回 { bvid, title, success, subtitlePath?, lan?, lanDoc?, error? }
 */
async function downloadOneSubtitle(client, item) {
  const { bvid, title } = item;
  try {
    const video = client.video(bvid);
    // 不指定 lan，用 SDK 默认偏好（ai-zh > zh-CN > 其它中文 > 首条）
    const dl = await bili.downloadSubtitle(video);
    if (!dl) {
      return { bvid, title, success: false, error: "该视频无字幕" };
    }
    // 保存为 JSON（含 body 数组 + title 字段，供 extract_text.py 解析标题）
    const fileName = `${sanitizeFn(title || bvid)}.json`;
    const filePath = path.join(BILI_SUBS_DIR, fileName);
    const payload = JSON.stringify({
      body: dl.content.body,
      title: title || "",
    });
    fs.writeFileSync(filePath, payload, "utf8");
    return {
      bvid,
      title,
      success: true,
      subtitlePath: filePath,
      lan: dl.entry.lan,
      lanDoc: dl.entry.lan_doc,
    };
  } catch (e) {
    // 友好化常见错误：-404「啥都木有」通常是受限视频（充电专属/区域限制）
    const msg = String((e && e.message) || e);
    const friendly = e && e.code === -404
      ? "视频受限，无法获取字幕"
      : msg;
    return { bvid, title, success: false, error: friendly };
  }
}

/**
 * 下载单个视频的字幕（供渲染层逐条调用以驱动进度条）。
 * 返回 { ok, result }，result 始终含 success 字段（true/false）。
 */
ipcMain.handle("bili:downloadSubtitle", async (_event, item) => {
  const client = getBiliClient();
  fs.mkdirSync(BILI_SUBS_DIR, { recursive: true });
  const result = await downloadOneSubtitle(client, item || {});
  return { ok: true, result };
});

/**
 * 批量下载字幕并保存为文件，返回每条结果（含可传给工作流的 subtitle_path）。
 * 默认选中文 / AI 中文字幕。
 * 返回 [{ bvid, title, success, subtitlePath?, lan?, lanDoc?, error? }]
 */
ipcMain.handle("bili:downloadSubtitles", async (_event, items) => {
  const client = getBiliClient();
  fs.mkdirSync(BILI_SUBS_DIR, { recursive: true });
  const results = [];
  for (const item of items || []) {
    results.push(await downloadOneSubtitle(client, item));
  }
  return { ok: true, results };
});
