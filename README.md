# MyWorkflow

本地通用工作流编排与执行引擎。Python 服务端 + Electron 客户端。

## 目录结构

```
my_workflow/
├── server/      # Python 服务端 (FastAPI + uvicorn, asyncio 单事件循环)
│   └── app/     # config / models / context / workflow_manager / execution_manager / api
├── client/      # Electron 客户端 (React + TS + Vite, hash 路由)
├── samples/     # 示例工作流 subtitle_summary
└── scripts/     # install.sh (拷贝示例工作流 + launchd 安装)
```

## 快速开始

### 1. 安装示例工作流

```bash
scripts/install.sh
# 拷贝 samples/workflows/ -> ~/.my_workflow/workflows/
# 可选开机自启: scripts/install.sh --launch
```

### 2. 启动客户端

```bash
cd client && npm install
npm start
# 生产模式：vite build 后启动 Electron；客户端启动时自动探测服务端，
# 未运行则用 uv 拉起 (端口 127.0.0.1:8765)
```

开发模式（Vite HMR + Electron）：

```bash
npm run dev
# 同时起 Vite dev server @ 5173 与 Electron；改动 React 代码即时热更新
```

类型检查 / Lint：

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint src
```

### 3. 独立启动服务端（可选）

```bash
cd server && uv run python -m app
```

### 4. macOS app 打包

```bash
scripts/build-macos-app.sh
# 产物：client/release/MyWorkflow-<version>-arm64.dmg
```

## 核心概念

- **工作流** = 一个文件夹 (uv project) + `workflow.yaml` + 脚本/Agent prompt；文件夹名即 id。
- **环节 (Stage)** 类型：`script` (python) / `bash` / `agent` (pi)。
- **执行 (Execution)** = 一次运行实例，独立 `work/` 目录 + `context.json` 共享字典。
- 阶段间通信：`context.json` (结构化) + `work/` 内文件 (大块文本)。
- `bash.run` / `agent.prompt` 支持 `${{ var }}` 模板替换 (Jinja2, 缺失变量报错)。
