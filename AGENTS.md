# AGENTS.md

本地通用工作流编排与执行引擎。Python 服务端 + Electron 客户端 + 独立 Bilibili TS SDK。

## 仓库结构

```
server/          # Python 服务端 (FastAPI + uvicorn, asyncio 单事件循环)
  app/
    main.py              # FastAPI app 工厂
    config.py            # 环境变量 -> Config (路径/端口)
    settings.py          # ~/.my_workflow/config.json 行为设置 (并发上限)
    models.py            # Pydantic v2 数据模型 (Workflow/Stage/ExecutionState...)
    context.py           # context.json 读写 + Jinja2 模板渲染 (${{ }})
    workflow_manager.py  # 发现/加载工作流文件夹
    execution_manager.py # 执行引擎核心 (asyncio Task + 子进程 + 信号量)
    log_streamer.py      # SSE 日志流 (async generator)
    pi_events.py         # 解析 pi --mode json 事件 -> 人话日志
    api/routes.py        # REST 路由 (/api/*)
    errors.py            # 异常层级 -> HTTP 映射
  tests/                 # pytest
client/          # Electron 客户端 (React 18 + TS + Vite)
  main.js / preload.js   # 主进程: 探测/拉起服务端 (打包模式直接运行内置 Python) + HTTP/SSE 代理 + 托盘常驻
  electron-builder.yml  # macOS 打包配置 (服务端经 extraResources 随 app 分发)
  scripts/gen-icons.mjs  # 生成应用/托盘图标 (纯 Node, 无依赖)
  src/
    App.tsx              # 路由表 (hash 模式)
    api/                 # client.ts (fetch 封装) / hooks.ts (TanStack Query) / useLogStream.ts (SSE)
    store/               # nav.ts (双板块路由历史链) / ui.ts (Zustand)
    components/          # workflows / executions / execution-detail / new-execution / bilibili / layout / common
    lib/                 # nav / format / labels / inputHistory
bilibili-sdk/    # 独立 TS SDK (Node 18+ 原生 fetch), 仅 client 依赖
samples/workflows/  # 内置示例 subtitle_summary (安装脚本拷到 ~/.my_workflow/workflows/)
scripts/install.sh        # 拷贝示例工作流 + 可选 launchd 开机自启
scripts/build-macos-app.sh # macOS 一键打包 (服务端 Python 运行时随 app 分发)
```

## 运行时路径 (用户家目录, 不在仓库内)

`~/.my_workflow/`：`workflows/<id>/` (一个文件夹=一套工作流=一个 uv project)、
`executions/{id}/` (`work/context.json` + `logs/` + `state.json`)、`logs/server.log`、`config.json`。

## 核心概念

- **Workflow** = 一个文件夹 (uv project) + `workflow.yaml` + 脚本/agent prompt。**文件夹名即唯一 id**；`name` 是展示名。
- **Stage** 类型 `script` (uv run python) / `bash` (bash -c) / `agent` (pi --mode json)。新增类型: 在 `execution_manager._run_stage` 的 `match` 加分支。
- **Execution** = 一次运行实例, 独立 `work/` + `context.json`。`stage_range` 是 stage id 名单 (须连续子序列), 不在名单中 → `skipped`。
- **阶段间通信**: `context.json` (结构化, 唯一通道) + `work/` 内文件 (大块文本)。script/bash 环节读改写 context; agent 一般只读。
- **模板替换**: `bash.run` / `agent.prompt` 支持 `${{ key }}` (Jinja2, `StrictUndefined` 缺失即报错); 过滤器 `quote` (shlex)、`basename`、`stem`。script 类型不参与替换, 自行读 context.json。

## 开发命令

```bash
# 服务端 (Python >=3.12, uv 管理)
cd server && uv run python -m app              # 独立启动 (127.0.0.1:8765)
cd server && uv run pytest                      # 测试
cd server && uv run ruff check .                # lint (line-length 100, py312)

# 客户端
cd client && npm install
cd client && npm run dev        # Vite HMR (5173) + Electron 并发
cd client && npm start          # 生产: vite build 后启 Electron (自动拉起服务端)
cd client && npm run typecheck  # tsc --noEmit
cd client && npm run lint       # eslint src

# Bilibili SDK
cd bilibili-sdk && npm run build      # tsc -> dist/
cd bilibili-sdk && npm run typecheck

# 示例工作流安装
scripts/install.sh              # 拷贝 samples -> ~/.my_workflow/workflows/
scripts/install.sh --launch     # 同上 + 安装 launchd 开机自启

# macOS 打包 (服务端 Python 运行时随 app 分发, 免安装 uv/Python)
scripts/build-macos-app.sh      # 产物: client/release/MyWorkflow-<ver>-arm64.dmg
SKIP_SERVER_DIST=1 scripts/build-macos-app.sh   # 调试打包流程时跳过 server-dist 重组装
```

## 关键架构不变量 (改动前务必理解)

1. **asyncio 单事件循环, 单线程无锁**。每个执行一个 `asyncio.Task`; 同步代码段 (无 `await`) 天然原子, `_executions` 读写无需加锁。禁止在循环中长阻塞——SSE 用 async generator + `asyncio.sleep` 轮询日志文件。
2. **子进程异步流式**: `create_subprocess_exec`, `start_new_session=True` (自身进程组); 取消用 `os.killpg` 杀进程组 (否则 bash/pi 派生子进程成孤儿, 取消不生效)。成败以**返回码**为准。
3. **两层并发信号量** (叠加, 都在标记 running 前 acquire): Layer 1 per-type 全局 (配置在 `config.json`, 启动时预创建); Layer 2 per-stage (配置在 `workflow.yaml` 的 `concurrency`, 按需缓存)。
4. **状态权威在内存** (`ExecutionManager._executions`), 每次变更原子写 `state.json` (临时文件 + `os.replace`)。`context.json` 同样原子写。服务端重启时扫描 executions, 把 running/pending 标记为 failed。
5. **路径一律 `pathlib.Path`**, 禁止字符串拼接。文件读取 API 须校验 path 不越界 `executions/{id}/` (防 `..`)。
6. **客户端不直接发 HTTP**: 经 `preload.js` 主进程代理 (规避 CORS/mixed-content)。服务端状态走 TanStack Query, UI 状态走 Zustand, 路由 hash 模式且自维护双板块历史链 (`store/nav.ts`)。
7. **macOS 打包** (`scripts/build-macos-app.sh` + `client/electron-builder.yml`): 服务端打包为 `extraResources/server-dist/` (可重定位 CPython 3.12 + `uv pip install --target` 依赖 + 源码), 打包后经 `process.resourcesPath` 定位, `PYTHONPATH` 注入依赖 (服务端派生子进程时会剥离, 不污染工作流环境); 关窗隐藏到托盘后台常驻, 单实例锁; 未签名/公证, 分发时接收方需 `xattr -cr` 去隔离属性。

## 编码约定

- **服务端**: 全量类型标注, Pydantic v2 手动校验请求体, `match` 分发, `pathlib`, 自定义异常 `logger.exception(...)` 记完整栈。`from __future__ import annotations`。
- **客户端**: 函数组件 + hooks, 优先 TanStack Query 管服务端状态, 不直接 `fetch` (走 `api/client.ts`)。eslint 规则见 `eslint.config.mjs` (`no-explicit-any` warn, 未用变量 warn)。
- **注释 / commit message 用中文** (与现有代码一致)。设计文档与代码注释是中文。
- **通用性原则**: 服务端对工作流内容零假设, 不引入业务概念 (如 bilibili 下载) 作为阶段类型——业务功能在客户端实现, 复用通用 API。
