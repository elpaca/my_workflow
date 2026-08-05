/**
 * main.js - Electron 主进程
 *
 * 职责：
 *   1. 探测服务器（GET /api/health），失败则用 uv 拉起服务器，轮询最多 30s。
 *   2. 记录是否由本进程拉起服务器；退出时回收（仅本进程拉起的才 kill）。
 *   3. 创建 BrowserWindow；代理渲染层的 HTTP / SSE 请求（规避 CORS、
 *      mixed-content、EventSource 限制）。
 *   4. macOS：window-all-closed 仅隐藏，保留服务器常驻。
 *   5. 按开发/生产加载渲染层（dev: Vite dev server @ 5173；prod: dist/renderer），
 *      并在 onHeadersReceived 动态注入 CSP（dev 放开 ws 以支持 HMR）。
 */

const { app, BrowserWindow, Menu, ipcMain, shell, session, nativeTheme } = require("electron");
const path = require("node:path");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");

const SERVER_HOST = process.env.MY_WORKFLOW_HOST || "127.0.0.1";
const SERVER_PORT = parseInt(process.env.MY_WORKFLOW_PORT || "8765", 10);
const BASE_URL = `http://${SERVER_HOST}:${SERVER_PORT}`;

// Dev mode: `electron . --dev` -> 加载 Vite dev server，保留服务器跨重启
const DEV = process.argv.includes("--dev");
const DEV_SERVER_URL = "http://127.0.0.1:5173";

// Resolve the server directory (../server relative to this file)
const SERVER_DIR = path.resolve(__dirname, "..", "server");

let mainWindow = null;
let serverProc = null;
let serverStartedByUs = false;
// 服务器连接状态（驱动菜单栏状态项标签；由 probeServer 轮询更新）。
let serverRunning = false;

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
  const uv = findUv();
  console.log(`[main] launching server: uv run --project ${SERVER_DIR} python -m app`);
  serverProc = spawn(
    uv,
    ["run", "--project", SERVER_DIR, "python", "-m", "app"],
    {
      cwd: SERVER_DIR,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, MY_WORKFLOW_HOST: SERVER_HOST, MY_WORKFLOW_PORT: String(SERVER_PORT) },
    }
  );
  serverProc.stdout.on("data", (d) => process.stderr.write(`[server] ${d}`));
  serverProc.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  serverProc.on("exit", (code) => {
    console.log(`[main] server process exited with code ${code}`);
    serverProc = null;
  });
  serverStartedByUs = true;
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
  const devCsp =
    "default-src 'self'; " +
    "style-src 'self' 'unsafe-inline'; " +
    "script-src 'self' 'unsafe-inline'; " + // Vite dev 用 inline / eval 模块
    `connect-src 'self' ws://127.0.0.1:5173 http://127.0.0.1:5173;`;
  const prodCsp =
    "default-src 'self'; style-src 'self' 'unsafe-inline';";
  const csp = DEV ? devCsp : prodCsp;
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [csp],
      },
    });
  });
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

/**
 * 周期性探测服务器，连接状态翻转时重建菜单更新状态项。
 * 菜单栏状态项由此驱动；渲染层的 toast 提示由 ServerConnectionMonitor 独立负责。
 */
function startStatusPoller() {
  setInterval(async () => {
    const up = await probeServer();
    if (up !== serverRunning) {
      serverRunning = up;
      buildMenu();
    }
  }, 5000);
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

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

app.whenReady().then(async () => {
  installCsp();
  try {
    await ensureServer();
  } catch (err) {
    console.error("[main]", err.message);
  }
  serverRunning = await probeServer();
  buildMenu();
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

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// macOS: keep server alive when all windows closed
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  // Dev mode: keep server alive so client restarts are fast.
  if (DEV) {
    console.log("[main] dev mode: keeping server alive");
    return;
  }
  if (serverProc && serverStartedByUs) {
    console.log("[main] stopping server process on quit");
    serverProc.kill();
  }
});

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
