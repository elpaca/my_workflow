# AGENTS.md — MyWorkflow 代码仓库导航

> 本文件是给「未来 AI agent / 新接手者」的快速上手地图。权威设计参考仍是
> [`docs/design.md`](docs/design.md)（覆盖完整设计意图与取舍）；本文聚焦
> **代码地图、实现细节、易踩坑点**，便于定位「改 X 要动哪个文件」。

## 1. 这是什么

**MyWorkflow** = 本地通用工作流编排与执行引擎（macOS 单用户）。Python 服务端
（FastAPI + asyncio）+ Electron 客户端（React + TS + Vite）。

- **工作流** = `~/.my_workflow/workflows/<id>/` 一个文件夹（自带 `pyproject.toml`
  是个 uv project）+ `workflow.yaml` + 脚本/agent prompt。**文件夹名即唯一 id**。
- **环节(Stage)** 三种类型：`script`（uv 跑 py）/ `bash`（任意命令）/ `agent`
  （默认调 `pi --mode json`）。
- **执行(Execution)** = 一次运行实例，独立 `work/` 目录 + 共享字典 `context.json`。
- 阶段间通信：`context.json`（结构化）+ `work/` 内文件（大块文本）。**无环境变量传参**。

示例工作流 `subtitle_summary`（B站字幕摘要）只是验证引擎能力的样例，不是软件目的。

---

## 2. 仓库结构

```
my_workflow/
├── server/                     # Python 服务端（一个 uv project，package=false）
│   ├── pyproject.toml          # 依赖：fastapi/uvicorn/pydantic/pyyaml/jinja2；dev: pytest/ruff
│   ├── uv.lock
│   └── app/
│       ├── __main__.py         # 入口：python -m app -> uvicorn.run(app, log_config=...)
│       ├── main.py             # create_app() 工厂：建 manager、recover()、注册路由
│       ├── config.py           # Config dataclass（from_env）；ensure_dirs()
│       ├── models.py           # ★ Pydantic v2 模型（state.json / API JSON 的 single source of truth）
│       ├── errors.py           # 异常层级 + HTTP 状态码/JSON 映射
│       ├── context.py          # ContextManager：context.json 读写 + Jinja2 ${{ }} 渲染
│       ├── settings.py        # UserSettings：加载 ~/.my_workflow/config.json（per-type 并发等）
│       ├── workflow_manager.py # WorkflowManager：发现/加载/校验 workflow.yaml
│       ├── execution_manager.py# ★ 执行引擎核心（asyncio Task、子进程、取消、恢复、信号量、日志）
│       ├── log_streamer.py     # LogStreamer：SSE async generator（按字节 offset tail）
│       ├── pi_events.py        # PiEventFormatter：pi --mode json 事件 -> 人话日志行
│       ├── logging_config.py   # dictConfig：console(INFO+) + 轮转文件(DEBUG+)；taskName 过滤器
│       └── api/routes.py       # ★ 所有 HTTP 路由 + 全局异常处理 + 文件浏览
├── client/                     # Electron 客户端
│   ├── package.json            # scripts: dev / build / start / typecheck / lint；依赖 @myworkflow/bilibili-sdk
│   ├── main.js                 # ★ 主进程：拉起服务端 + HTTP/SSE 代理 + CSP + 窗口 + bilibili IPC（SDK 调用 + cookie/收藏持久化）
│   ├── preload.js              # contextBridge 暴露 window.api（request/serverStatus/SSE.../bili.*）
│   ├── vite.config.ts          # base:'./'（file:// 友好）；alias @ -> src
│   ├── tsconfig.json           # strict + exactOptionalPropertyTypes + noUncheckedIndexedAccess
│   └── src/
│       ├── main.tsx            # React 挂载入口
│       ├── App.tsx             # 布局 + hash 路由表
│       ├── styles.css          # 全局样式（含 macOS vibrancy 适配）
│       ├── api/
│       │   ├── types.ts        # ★ 与服务端 models.py 对齐的 TS 类型 + window.api 声明
│       │   ├── client.ts       # api 对象：经主进程代理的请求方法 + ApiError
│       │   ├── hooks.ts        # ★ React Query hooks（queryKey 工厂 qk + mutations）
│       │   └── useLogStream.ts # SSE 日志流 hook（ref+state 合流，自动清理）
│       ├── store/ui.ts         # Zustand：执行列表筛选 / toast / 确认框（纯 UI 状态）
│       ├── lib/{format,labels}.ts # 时间/耗时/状态文案/wfDisplayName 工具
│       └── components/
│           ├── common/{QueryState,StatusBadge,BackButton}.tsx
│           ├── layout/{Sidebar,Toasts,ConfirmDialog,ServerConnectionMonitor}.tsx
│           ├── workflows/{WorkflowsList,WorkflowDetail,WorkflowStageEditor,WorkflowInputsEditor}.tsx
│           ├── new-execution/{BatchExecution,BatchInputsTable,StagePicker,WorkflowSelect}.tsx
│           ├── executions/{ExecutionsList}.tsx
│           ├── execution-detail/{ExecutionDetail,StageTimeline,CombinedLogViewer,
│                                  ContextViewer,FileBrowser,ResizableSplit}.tsx
│           └── bilibili/{BiliHome,UserVideos}.tsx  # B站集成：cookie/搜索/收藏/投稿/字幕导入
├── bilibili-sdk/               # 独立 TS SDK（仿 bilibili-api-dev 的 user/video/ass）
│   ├── src/{types,credential,avbv,wbi,http,user,video,subtitle,ass,chrome_cookies,index}.ts
│   └── dist/                   # CommonJS 输出，供 main.js require
├── samples/workflows/subtitle_summary/  # 示例工作流（install.sh 拷到用户目录）
│   ├── workflow.yaml
│   ├── extract_text.py         # script 环节样例：解析字幕、更新 context.json
│   └── *.agent.md              # agent 环节 prompt（含 ${{ }} 替换）
├── scripts/install.sh          # 拷贝示例 + 可选 launchd agent 安装/卸载
├── docs/design.md              # ★ 权威设计文档（架构/数据模型/API/扩展）
└── README.md
```

运行时目录（用户家目录）：

```
~/.my_workflow/
├── config.json                # 用户设置（per-type 并发上限等，首启写默认值）
├── bilibili.json              # B站集成状态（credential + favorites + source），由 Electron 主进程写
├── bilibili_subtitles/        # 从 B站下载的字幕 JSON（{title}.json，含 body 数组 + title）
├── workflows/<workflow_id>/    # workflow 文件夹（uv project + workflow.yaml + 脚本）
├── executions/{execution_id}/
│   ├── work/                   # 该次执行 cwd；含 context.json（阶段间唯一结构化通道）
│   ├── logs/execution.log      # 合并日志
│   ├── logs/{stage_id}.log     # 单环节日志
│   ├── state.json              # ExecutionState 快照（每次变更原子写）
│   └── logs.json               # 各环节实际命令/prompt 记录（可回放/审视）
└── logs/server.log             # 服务端日志（轮转 10MB×5）
```

---

## 3. 架构与进程模型

```
Electron 客户端 ──HTTP/SSE(经主进程代理)──> FastAPI 服务端(asyncio 单事件循环)
   · main.js 探测 /api/health，失败则 uv 拉起服务端(127.0.0.1:8765)         · 发现/加载 workflow
   · 渲染层不直接发 HTTP（规避 CORS/mixed-content）                       · 每执行一个 asyncio.Task
   · SSE 经主进程 webContents.send 转发                                   · context.json 共享字典
   · (Phase 2) B站/定时/通知——全在客户端                                  · 状态持久化 + 启动恢复
```

**服务端并发模型**（核心设计，见 `execution_manager.py`）：
- asyncio **单事件循环、单线程**。每个执行 = 一个 `asyncio.Task`（命名 `exec-<id>`）；
  环节在执行内**顺序** `await`。
- 子进程用 `asyncio.create_subprocess_exec`（非阻塞），`start_new_session=True`
  使子进程自成进程组（取消时能 killpg 杀整棵树）。
- **单线程无锁**：同步代码段（不含 `await`）天然原子，`_executions`/`state.json`
  读写无需加锁。小文件 I/O（state.json/context.json）保持同步（本地单用户、文件极小）。
- uvicorn 单事件循环处理 HTTP；SSE = `async` generator + `StreamingResponse`
  + `asyncio.sleep` 轮询（不占线程）。

---

## 4. 核心概念速查

| 概念 | 要点 |
|---|---|
| **workflow id** | = 文件夹名（yaml 里写 `id` 会被忽略/覆盖）。`name` 是展示名。 |
| **stage_range** | `POST /api/executions` 可选 `stage id 名单`，必须是 stages 的**连续子序列**，否则 422。不在名单的环节置 `skipped`。 |
| **context.json** | 位于 `work/` 内，环节 cwd 即 `work/`，故脚本直接 `open("context.json")`。inputs 以顶层键写入；脚本读-改-写（原子写）追加产出；agent 一般只读不改。 |
| **模板替换** | `bash.run` / `agent.prompt` / `workflow.execution_title` 支持 `${{ var }}`（Jinja2 自定义定界符，`StrictUndefined` 缺失即报错）。过滤器：`quote`(shlex)、`basename`(取文件名)、`stem`(去后缀文件名)。`script` 类型**不**参与替换。 |
| **成败判定** | 所有类型以子进程**返回码**为准：0=completed，非0=failed。失败时看该环节 `logs/{stage_id}.log`。 |
| **execution_title** | 创建时针对初始 context 渲染一次，存入 `state.title`。优先级：用户传入 title > workflow 模板 > None(客户端回退显示 id)。渲染失败静默回退 None。 |
| **concurrency** | 两层叠加，均在标记 running 前获取（排队期间保持 pending）。**Layer 1 per-type**（全局，`config.json` 的 `concurrency.by_type`，默认 `agent:8`）：按环节类型跨所有工作流限流。**Layer 2 per-stage**（`workflow.yaml` 的 `concurrency`）：按 `(workflow_id, stage_id)` 限流。先获取 per-stage（更具体）、再获取 per-type（全局），释放相反；两者中较紧的决定实际并发度。容量创建时固定，改配置需重启。 |
| **resume** | 在**原地**续跑（复用 exec_id/exec_dir/work_dir，不新建）。from_stage 起的环节重置 pending 重跑，之前的 completed 保留；context.json 不重写；重跑环节的单环节日志截断。 |

---

## 5. 服务端模块详解

### `server/app/config.py` - `Config`
- `@dataclass(frozen=True)`，`Config.from_env()` 读环境变量。默认根 `~/.my_workflow`
  （可用 `MY_WORKFLOW_HOME` 覆盖）。
- 环境变量：`MY_WORKFLOW_HOST`(127.0.0.1) / `_PORT`(8765) / `_WORKFLOWS_DIR` /
  `_EXECUTIONS_DIR` / `_LOGS_DIR`。
- `ensure_dirs()` 建运行时目录。仅监听 127.0.0.1（本地优先）。
- 含 `root`（运行时根）与 `settings_path`（`<root>/config.json`）字段，供 `UserSettings` 定位用户设置文件。

### `server/app/models.py` — Pydantic v2 模型（★ single source of truth）
- **Workflow 配置**：`WorkflowInput` / `WorkflowStage` / `Workflow`（`extra="forbid"` 严格）。
  - `WorkflowStage.concurrency: int | None = Field(ge=1)`。
  - `Workflow.execution_title: str | None`（Jinja 模板）。
  - `Workflow.stage_ids` property。
- **执行状态**：`StageState` / `ExecutionState`（`state.json` 的格式）。
  - `ExecutionState.stage_range: list[str] | None`（None=全部）。
  - `ExecutionState.title: str | None`。
- **命令日志**：`StageCommand` / `ExecutionLogs`（`logs.json` 的格式）。
- datetime 在 JSON 中序列化为 ISO 字符串（API 返回 `model_dump(mode="json")`）。

### `server/app/errors.py` — 异常层级
- 基类 `MyWorkflowError`（带 `status_code`/`code`/`to_dict()`）。
- 子类：`WorkflowNotFoundError`(404) / `WorkflowConfigError`(422,带 detail) /
  `ExecutionNotFoundError`(404) / `ExecutionStateError`(409) /
  `StageExecutionError`(500,带 stage_id/returncode/tail) / `StageCancelled` /
  `ContextRenderError`(422,带 stage_id) / `ValidationError`(422)。
- 注意：`StageCancelled` 没有 status_code（不直接映射 HTTP，是执行引擎内部控制流）。

### `server/app/context.py` — `ContextManager`
- 构造时建 Jinja2 `Environment`：`${{ }}` / `}}` 定界符，`StrictUndefined`，
  `keep_trailing_newline=True`，注册 `quote`/`basename`/`stem` 过滤器。
- `read()` / `write(data)`（原子：写 `.json.tmp` 再 `os.replace`）/ `update(**kwargs)`。
- `render(template_str, stage_id)` → 缺失变量抛 `ContextRenderError`。
- `render_file(file_path, stage_id)` → 文件不存在也抛 `ContextRenderError`。

### `server/app/workflow_manager.py` — `WorkflowManager`
- `list_workflows()`：遍历 `workflows_dir` 子目录，有 `workflow.yaml` 即尝试加载；
  无效的跳过（warning）。
- `load(workflow_id)`：`_workflow_dir` 防路径穿越（拒 `/`、`\`、`..`）。
- `_parse`：yaml 解析 → 强制 `raw["id"]=workflow_id`（文件夹名权威）→ agent 类型
  默认 `engine="pi"` → Pydantic 校验 → 语义校验（inputs 非空/去重、stage 必填字段、
  stage id 唯一）。
- `workflow_dir(workflow_id)`：返回工作流文件夹绝对路径（供 API 返回 `dir` 字段）。
- `save(workflow_id, data)`：校验后用 **ruamel.yaml round-trip** 写回 `workflow.yaml`，
  **保留原有注释/格式**。stages 按 `id` 匹配原地更新字段（type 变更时先清 type-specific
  keys 再设新字段）；inputs 整表重建。不增删 stage（涉及脚本/prompt 文件）。`_validate`
  被 load 和 save 复用。模块级 `_apply_to_rt(raw, wf)` 把字段写回 ruamel CommentedMap。

### `server/app/execution_manager.py` — `ExecutionManager`（★ 引擎核心）

**内部状态**（单线程无锁）：
```
_executions: dict[str, ExecutionState]        # 权威状态
_tasks:       dict[str, asyncio.Task]         # 执行任务句柄
_procs:       dict[str, Process | None]       # 当前子进程（供取消）
_cancel_flags: set[str]                       # 取消标志
_semaphores:  dict[(wf_id, stage_id), Semaphore]  # per-stage 跨执行并发信号量（Layer 2，按需创建不淘汰）
_type_semaphores: dict[stage_type, Semaphore] # per-type 全局并发信号量（Layer 1，启动时按 config.json 预创建）
```

**关键方法**：
- `recover()`：启动时同步扫描 `executions/`，加载各 `state.json`；`running`/`pending`
  的标记 `failed`（error="Interrupted (server restart)"）。**在事件循环启动前跑**。
- `create_execution(workflow_id, inputs, stage_range, title)`：
  1. `load` workflow + `_validate_stage_range`（连续子序列校验）。
  2. 生成 `exec_id` = `<wf_id>_<YYYYMMDD_HHMMSS>_<6hex>`。
  3. 建 `work/`/`logs/`，写初始 `context.json`（含元数据 + inputs）。
  4. 解析 `title`（用户传入 > `execution_title` 模板渲染 > None）。
  5. 建 `ExecutionState`、`_write_state`、`asyncio.create_task(_run_execution, name="exec-<id>")`。
- `resume_execution(src_exec_id, from_stage, title)`：**原地续跑**。校验 from_stage
  在原 range 内；重置 from_stage 起的环节为 pending（清 error/时间戳）；执行级状态
  重置 pending（保留 started_at 记录首次启动）；截断重跑环节的单环节日志；**不重写
  context.json**；再次 `create_task`。拒绝对 running/pending 的执行 resume（409）。
- `cancel(exec_id)`：拒绝非 pending/running（409）；加 cancel 标志；`_kill_proc_group`
  发 SIGTERM，`wait_for(3s)` 超时 SIGKILL。
- `delete(exec_id)`：拒绝 running/pending（409）；`asyncio.to_thread(rmtree)`。
- `get_context` / `get_logs_json` / `list_executions(workflow_id?, status?)`。

**`_run_execution`（执行 Task 主体）**：
- 置 running（保留首次 started_at）→ 遍历 stages：
  - 不在 range → `skipped`。
  - 已 `completed`（resume 场景）→ 跳过保留。
  - 检测 cancel 标志 → 该环节 cancelled、outcome=cancelled、break。
  - **获取信号量**（两层叠加）：先 per-stage 信号量（若 stage 有 concurrency，Layer 2）→ 检测 cancel → 再 per-type 信号量（若该类型有上限，Layer 1）→ 检测 cancel → 置 running。
  - 跑 `_run_stage`；`StageCancelled`→cancelled+break；`StageExecutionError`→failed+break。
  - `finally` 按获取相反顺序释放（先 per-type 再 per-stage，用 acquired 标志安全释放）。
- 终态 outcome（completed/cancelled/failed）写 state，写 `execution.log` 结束分隔。
- `finally`：关 log 句柄、清 `_procs`/`_cancel_flags`。

**`_run_stage`（单环节，最复杂）**：
- `_build_cmd`（match stage.type）→ 拿 `(cmd, display, output_mode, prompt)`。
  - script: `uv run --project <wf_dir> -- python <wf_dir>/<script>`
  - bash: 渲染 `run` → `bash -c "<rendered>"`
  - agent(pi): `pi --mode json --no-session --approve [--model][--thinking] <rendered_prompt>`
- 写日志 header（agent 环节单环节日志不写 header，命令在左栏 prompt 区体现；
  `execution.log` 仍保留 header 作分隔）。
- `create_subprocess_exec(..., start_new_session=True, limit=64*1024*1024)`：
  - **limit 提到 64MB**：默认 64KB 会因 pi 单行大 JSON（如 read 大文件结果）触发
    "chunk is longer than limit" 永久挂住 reader。
- **reader task + asyncio.Queue** 模式（而非直接 wait_for readline）：
  - 独立 task 逐行 `readline` 入队，EOF 入 `None` 哨兵。这样主循环能在静默时发心跳、
    在取消时强制收尾，且规避 readline 的取消边界问题。
  - reader 异常/被取消时**务必**投递 `None` 哨兵，否则主循环永等 EOF。
- 主循环：`wait_for(queue.get(), 0.5)` 超时分支处理：
  - cancel 标志 → kill SIGKILL + break。
  - proc 已退出但 reader 未送 EOF（孙子进程占着 stdout 管道）→ 记 `exit_seen_at`，
    给 2s 宽限再 break（**second-chance**，防永久挂住）。
  - 静默超 `HEARTBEAT_INTERVAL`(15s) → 写 `… (elapsed Ns, still running)` 心跳。
- `output_mode=="json"` → `PiEventFormatter` 处理每行；否则 `_LogWriter.filter_line`
  （剥 ANSI/OSC）直写。
- 收尾：`wait_for(proc.wait(), 5)` 超时 SIGKILL；cancel 未完成的 reader task；
  returncode≠0 且 cancel 标志 → `StageCancelled`，否则 `StageExecutionError(stage_id, rc, tail)`。

**`_clean_env()`**：剥离 `VIRTUAL_ENV`/`PYTHONPATH`/`PYTHONHOME`/`UV_*`，避免服务端
自身 venv 污染 workflow 的 `uv run`（但保留 PATH 让 uv/pi 可被找到）。

**`_LogsJson`**：记录各环节实际 command/prompt 到 `logs.json`，每次变更原子重写
（resume 时先加载既有记录，已 completed 环节保留）。

### `server/app/pi_events.py` — `PiEventFormatter`
- 消费 `pi --mode json` 每行 JSON 事件，经 `on_output` 回调写人话日志行。
- 先 ANSI strip（pi 偶尔前缀 OSC `]777;notify;...` 会破坏 JSON 解析）。
- 事件：`agent_start/end`→🤖；`message_update` 内 `thinking_*`→只留 💭 marker
  （抑制冗长思考内容）；`text_delta`→**行缓冲**输出（按 \n 切，保持日志行序）；
  `tool_execution_start`→`🔧 name: 摘要`；`tool_execution_end`→错误 ⚠ / bash 输出缩进。
- `flush()` 在心跳等带外写入前冲刷缓冲；`finish()` 流结束后冲刷。
- 解析防御式（全 `dict.get`），未知事件不崩。

### `server/app/log_streamer.py` — `LogStreamer`
- `stream(exec_id, stage?, offset=0)` async generator：按字节 offset tail 目标日志文件，
  新增字节按行 yield `data: <line>\n\n`。
- **offset 对齐**：客户端先 `GET /logs` 拿到文件 `size`，再以此 size 作 SSE offset，
  避免历史与增量重复/丢失。
- 停止条件：watched target 终态且无新字节 → `event: done`；空闲超 `IDLE_TIMEOUT`(300s)
  → `event: done`（reason=timeout）。`POLL_INTERVAL=0.3s`。

### `server/app/api/routes.py` — 路由（★ 见 §7 端点表）
- `register_routes(app)` 内部定义所有路由 + 中间件 + 异常处理。
- 中间件注入 `request_id`（`secrets.token_hex(8)`）到 `request.state` 并写响应头
  `X-Request-ID`。
- 请求体**手动校验**（非 Pydantic request model）：`create_execution`/`resume_execution`
  解析 JSON 并逐字段校验类型，失败抛 `ValidationError`(422)。
- 全局异常处理：`MyWorkflowError`→对应 status+to_dict（并 `logger.warning` 带栈）；
  `StarletteHTTPException`→404 JSON；其它 `Exception`→500 + request_id（`logger.exception`
  完整栈，不向客户端泄露内部细节）。
- 文件浏览 `_safe_join`：拒绝对路径、`.resolve()` 后校验仍在 `work_dir` 内（防 `..` 穿越）。

### `server/app/logging_config.py`
- `dictConfig`：console(stderr, INFO+, 简格式) + `RotatingFileHandler`(DEBUG+, 10MB×5, 详细格式)。
- 格式含 `%(taskName)s`（asyncio 下 task 名是有效并发标识，替代 threadName）。
- `TaskNameFilter` 从 `asyncio.current_task()` 取名（执行 task=`exec-<id>`，无任务=`main`）。
- `build_log_config` 返回 dict，同时传给 `uvicorn.run(log_config=...)` 避免 uvicorn 覆盖。

### `server/app/__main__.py`
- `main()`：`Config.from_env()` → `configure_logging` → `create_app` →
  `uvicorn.run(app, host, port, log_config=build_log_config(...), access_log=False)`。
- `access_log=False`（自己的日志体系已够）。

---

## 6. 客户端详解

### 进程模型（`client/main.js`）
- `app.whenReady()` → `installCsp()` → `ensureServer()`：
  - `probeServer()`（GET /api/health）失败则 `spawnServer()`（`uv run --project <server> python -m app`），
    轮询最多 30s。
  - `findUv()`：扩展 PATH（`~/.local/bin`、`/usr/local/bin`、`/opt/homebrew/bin`）找 uv。
- `before-quit`：dev 模式保留服务端；生产模式仅 kill 自己拉起的进程。
- `stopServer()`：kill 自己 spawn 的 + `lsof -ti tcp:PORT -sTCP:LISTEN` 清理外部启动的
  （`-sTCP:LISTEN` 避免误杀本进程对端口的出站连接）。
- **HTTP 代理** `proxyRequest`：渲染层 `window.api.request` → ipcMain → `http.request`
  到 `127.0.0.1:8765`，返回 `{status, data}`。规避 CORS/mixed-content/EventSource 限制。
- **SSE 代理** `proxySSE`：长连接转发，按 `\n\n` 切事件块，解析 `event:`/`data:`，
  `webContents.send(channel, {event, data})`；`done` 事件 `req.destroy()`。
- IPC：`api:request` / `api:serverStatus` / `api:restartServer` / `api:subscribeLogs`
  / `api:unsubscribeLogs`。SSE 用自增 `seq` + `sse:logs:<seq>` channel。
  另有 `shell:openInFinder` / `shell:openInVSCode`（打开工作流文件夹，VS Code 优先
  `code` 命令、回退 `open -a "Visual Studio Code"`、再回退 Finder）。
  另有 `bili:*` 系列（见 §6a Bilibili 集成）。
- CSP：生产严格 `default-src 'self'`；dev 放开 ws/http 5173 支持 HMR。
- 窗口：macOS `hiddenInset` + `vibrancy: under-window`；其它平台默认标题栏 + 跟随明暗的背景色。
- `window-all-closed`：macOS 仅隐藏（保留服务端常驻），其它平台 quit。

### preload（`client/preload.js`）
- `contextBridge.exposeInMainWorld("api", {...})`：`request` / `serverStatus` /
  `restartServer` / `getPathForFile`（Electron 32+ 替代已移除的 `File.path`，用于拖拽填路径）
  / `subscribeLogs` / `unsubscribeLogs` / `on`（监听 SSE channel）。
  另有 `bili` 子对象（`getStatus`/`importChromeCookie`/`setCookie`/`clearCookie`/
  `addFavorite`/`removeFavorite`/`searchUsers`/`getUserInfo`/`getUserVideos`/
  `checkSubtitles`/`downloadSubtitles`）与 `openInFinder`/`openInVSCode`。

### API 层（`client/src/api/`）
- **`types.ts`**：与服务端 `models.py` 手写对齐的 TS 类型 + `window.api` 全局声明。
  `isActive(status)` 判断是否需轮询/日志流。`LogsResponse.size` 是 SSE 起点 offset。
- **`client.ts`**：`ApiError`（带 status/detail）；`send<T>` 封装：status 0→"无法连接服务端"，
  ≥400→抛 ApiError(服务端 message)。`api` 对象汇总所有资源方法（workflows/executions/
  logs/files/SSE 订阅）。
- **`hooks.ts`**：React Query hooks。`qk` queryKey 工厂（层级数组，便于精确失效）。
  - `useExecution(id)`：active 时 `refetchInterval: 2000`，终态停（消灭手写 setInterval）。
  - mutations（create/cancel/resume/delete）成功后 `invalidateQueries`/`setQueryData`。
  - `retryFn`：4xx 不重试，其它最多 2 次。
- **`useLogStream.ts`**：SSE hook。`contentRef`（ref，供回调追加避免闭包陈旧）+ `state`
  （触发重渲染）。切换 exec/stage/live 时清空累积内容（避免上一环节残留）。`done`/`:end`/`:error`
  事件处理 + 卸载时 unsubscribe。

### 状态管理
- **服务端数据** → React Query（缓存/失效/轮询/去重）。
- **纯 UI 状态** → Zustand（`store/ui.ts`）：执行列表筛选 `{workflow_id, status}`、
  toast 队列（3.5s 自动移除）、确认框（Promise 化的 `confirm(message, danger?)`）。

### 路由（`App.tsx`，hash 模式）
- `/workflows` / `/workflow/:id` / `/new-execution` / `/new-execution/:id` /
  `/executions` / `/execution/:id` / `/bili` / `/bili/user/:uid`。默认重定向到 `/workflows`。

### 关键组件
- **`NewExecution`**：工作流选择 + 标题 + KV 输入（`KvEditor`，支持拖文件填绝对路径）
  + 环节范围勾选（`StagePicker`，需连续）。切换 workflow 时按其 `inputs` 预填 KV key
  （`kvWfRef` 防止 refetch 覆盖用户编辑），清空 stage range。提交后跳 `/execution/:id`。
- **`ExecutionDetail`**：`useExecution` 轮询；阶段时间线（`StageTimeline`，可点击已开始
  环节看日志，失败/取消环节可「重跑」=resume）；三 tab：日志(`CombinedLogViewer`)/
  上下文(`ContextViewer`)/文件(`FileBrowser`)。`useLayoutEffect` 自动跟随 current_stage
  切日志，用户手动点选非当前环节后停止跟随（`userPickedRef`）。
- **`CombinedLogViewer`**：左栏命令/prompt（`logs.json`，running 时 2s 轮询刷新）+
  右栏日志（running→SSE 实时流，否则历史查询）。autoScroll 跟随到底。
- **`StageTimeline`**：`resumable`（执行已结束）时失败/取消环节显示「重跑」按钮。

### 构建/类型
- Vite `base: "./'`（file:// 友好），`outDir: dist/renderer`。alias `@`→`src`（vite + tsconfig 双配置）。
- tsconfig **极严**：`strict` + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`
  + `noUnusedLocals/Parameters`。改客户端代码注意这些会报错。

### 6a. Bilibili 集成（`bilibili-sdk/` + `client` bilibili 模块）

独立 TS SDK（`bilibili-sdk/`）仿 Python `bilibili-api-dev` 的 `user.py` / `video.py` /
`ass.py`，重写了 WBI 签名、AV↔BV、用户搜索/信息/投稿、字幕获取、ASS 转换。
**零运行时 npm 依赖**，仅用 Node 全局 `fetch` + `node:crypto` + `node:sqlite`。
编译为 CommonJS（`dist/`），供 Electron 主进程 `require`。

**`bilibili-sdk/src/` 关键模块**：
- `wbi.ts`：nav 取 img/sub key -> 派生 mixin_key（OE 排列表）-> `w_rid` 签名（自动缓存 + -403 重试）。
- `http.ts`：HttpClient（Credential + WBI 缓存 + dm 指纹 + 重试 + `{code,message,data}` 脱壳）。
- `user.ts`：`search` / `getInfo` / `getVideos`（order: pubdate/click/stow）。
- `video.ts`：`getInfo` / `getCid` / `getSubtitles` / `fetchSubtitleContent`。
- `subtitle.ts`：`pickSubtitle`（偏好 ai-zh > zh-CN > 其它中文 > 首条）/ `downloadSubtitle`。
- `ass.ts`：字幕 JSON -> ASS / SRT / JSON（ASS 结束时间 -0.01s，换行转 `\N`）。
- `chrome_cookies.ts`：从本地 Chrome 提取 bilibili cookie（macOS，解密 v10）。

**`chrome_cookies.ts` 解密流程**（macOS）：
1. 拷贝 `~/Library/Application Support/Google/Chrome/Default/Cookies`（SQLite）到临时文件（避锁）。
2. `security find-generic-password -wa Chrome` 取 Keychain 「Chrome Safe Storage」密码。
3. `PBKDF2-HMAC-SHA1(pwd, salt='saltysalt', iter=1003, dkLen=16)` 派生 AES-128 密钥。
4. 加密值前 3 字节是 `v10` 前缀，其余是 AES-128-CBC 密文（IV=16×0x20）。
5. 解密后前 32 字节是 SHA256 哈希，其余才是真实 cookie 值。
> 首次调用 `security` 会弹 macOS 授权框，点「始终允许」后续不再提示。

**客户端集成**（`main.js` + `preload.js` + `src/api/` + `src/components/bilibili/`）：
- 主进程持久化 `~/.my_workflow/bilibili.json`（`{ credential, favorites, source }`），
  单例 `BilibiliClient`（凭据变更时重建）。字幕下载到 `~/.my_workflow/bilibili_subtitles/{title}.json`。
- IPC `bili:*` 全部经主进程调 SDK，返回 `{ ok, error?, ...data }` 信封。
- **`BiliHome`**：三行布局——cookie 状态条（从 Chrome 导入 / 手动填 / 清除）+
  搜索框（用户名/UID，纯数字直查 acc/info）+ 收藏 UP 主网格（头像 + 用户名 + 星标）。
- **`UserVideos`**：排序（发布/播放/收藏）+ 视图切换（网格/列表）+ 多选 +
  「导入字幕工作流」（批量下载中文字幕 -> 创建 `subtitle_summary` 执行）+
  已转换检测（查 `subtitle_summary` 执行标题匹配 `bilibili - {up} - {title}`）。
- **字幕导入流程**：`bili:downloadSubtitles` 下载字幕存 JSON（含 `body` + `title` 字段）->
  渲染层 `api.createExecution({ workflow:'subtitle_summary', inputs:{subtitle_path, up_name},
  title:'bilibili - {up} - {title}' })`。`extract_text.py` 从 JSON 读 body 数组 + title。
- **已转换检测**：`useExecutions({workflow_id:'subtitle_summary'})` 查全部执行，
  客户端按标题 `bilibili - {up} - {title}` 匹配，`slice(2).join(' - ')` 提取视频标题（兼容标题含 `-`）。
  completed 显示「✓ 已转换」（可点击跳执行），running/pending 显示「转换中…」。

---

## 7. API 端点表（前缀 `/api`）

| 方法 | 路径 | 说明 | 实现位置 |
|---|---|---|---|
| GET | `/api/health` | 健康检查（带 request_id） | routes.py |
| GET | `/api/settings` | 读取生效中的用户设置（per-type 并发上限等，来自 `config.json`，只读） | routes.py |
| GET | `/api/workflows` | 工作流列表（summary，不含 inputs/完整 stages） | routes.py |
| GET | `/api/workflows/{id}` | 工作流详情（含 inputs + 完整 stages + dir 绝对路径） | routes.py |
| PUT | `/api/workflows/{id}` | 更新工作流配置（round-trip 保留 yaml 注释；body 为完整配置） | `exec_mgr`→`wf_mgr.save` |
| POST | `/api/executions` | 创建并启动执行（body: workflow/inputs/stage_range?/title?）→ 201 + ExecutionState | `exec_mgr.create_execution` |
| GET | `/api/executions` | 执行列表（?workflow_id&status 过滤） | `list_executions` |
| GET | `/api/executions/{id}` | 执行详情（完整 state） | `get` |
| GET | `/api/executions/{id}/context` | 读当前 context.json | `get_context` |
| GET | `/api/executions/{id}/logs` | 同步取日志末尾 N 行（?stage&tail）；返回 size 作 SSE offset | routes.py |
| GET | `/api/executions/{id}/logs.json` | 各环节实际命令/prompt 记录 | `get_logs_json` |
| GET | `/api/executions/{id}/logs/stream` | SSE 实时日志流（?stage&offset）；终态发 `event: done` | `log_streamer.stream` |
| POST | `/api/executions/{id}/cancel` | 取消运行中执行 | `cancel` |
| POST | `/api/executions/{id}/resume` | 原地续跑（body: from_stage/title?） | `resume_execution` |
| DELETE | `/api/executions/{id}` | 删除执行记录与工作目录 | `delete` |
| GET | `/api/executions/{id}/files` | 列 work/ 文件（无 path）或读某文件（?path） | routes.py（`_safe_join` 防穿越） |

> FastAPI 的 docs/redoc/openapi **已禁用**（`main.py` 里 `docs_url=None` 等）——
> API 面由设计文档固定，不暴露交互文档。

---

## 8. 状态机

```
Execution: pending -> running -> (completed | failed | cancelled)
Stage(在 range 内): pending -> running -> (completed | failed | cancelled)
Stage(不在 range): skipped（不进 pending/running）
```

- 非选中环节直接 `skipped`。
- resume：from_stage 起的环节重置 pending 重跑；之前的 completed 保留。
- 启动恢复：`running`/`pending` 的执行及其环节 → `failed`（"Interrupted (server restart)"）。

---

## 9. 构建 / 运行 / 测试命令

### 服务端
```bash
cd server
uv run python -m app                 # 独立启动（127.0.0.1:8765）
uv run pytest                        # 测试（dev 依赖）
uv run ruff check app                # lint（line-length=100, py312, 选 E/F/W/I/UP/B/SIM）
uv run ruff format app               # 格式化
```

### 客户端
```bash
cd client
npm install
npm start                            # 生产：vite build 后启动 Electron（自动拉起服务端）
npm run dev                          # 开发：Vite HMR @5173 + Electron（保留服务端跨重启）
npm run typecheck                    # tsc --noEmit（极严）
npm run lint                         # eslint src
```

### Bilibili SDK
```bash
cd bilibili-sdk
npm install                         # 零运行时依赖，仅 typescript/node 类型
npm run build                       # tsc -> dist/（CommonJS，供 main.js require）
```

### 安装示例 / 开机自启
```bash
scripts/install.sh                   # 拷贝 samples/workflows/ -> ~/.my_workflow/workflows/
scripts/install.sh --launch          # 额外安装 launchd agent（开机自启，异常退出重启）
scripts/install.sh --uninstall-launch
```

---

## 10. 约定与模式（改代码前必读）

1. **类型标注全量**，服务端目标 mypy/pyright strict；客户端 tsconfig 极严
   （`exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`——可选字段访问要判空，
   数组索引是 `T | undefined`）。
2. **路径一律 `pathlib.Path`**，禁止字符串拼接。
3. **原子写**：`state.json`/`context.json`/`logs.json` 先写 `.tmp` 再 `os.replace`。
4. **分发用 `match stage.type`**：新增环节类型只需加分支 + `_run_<type>` 方法
   （见 `_build_cmd`）。**不新增业务阶段类型**（如 bilibili_download），业务由客户端做。
5. **模板渲染失败即报错**（`StrictUndefined` → `ContextRenderError` 422），不静默插空串。
   例外：`execution_title` 渲染是 best-effort，失败静默回退 None。
6. **异常用 `logger.exception(...)`**（等价 exc_info=True）确保完整 traceback 入日志。
7. **asyncio 规范**：禁止事件循环内长阻塞；SSE 用 async generator + `asyncio.sleep`；
   小文件 I/O 保持同步（可接受）。
8. **客户端不直接发 HTTP**：一律走 `window.api.request`（主进程代理）。新增 API 调用走
   `client.ts` 的 `api` 对象 + `hooks.ts` 的 React Query hook。
9. **服务端数据进 React Query，纯 UI 状态进 Zustand**——不要混。
10. **id vs name**：id（文件夹名）是标识符，name（yaml 内必填）是展示名；显示优先 name
    次显 id（`lib/labels.ts` 的 `wfDisplayName`；执行显示名优先 `title` 次显 id）。

---

## 11. 易踩坑点 / 非显而易见的细节

- **resume 是原地续跑，不是新建执行**。复用 exec_id/exec_dir/work_dir；之前 completed
  环节保留；context.json 不重写；重跑环节的单环节日志被截断（`execution.log` 保留完整时间线）。
  → 删 execution 时 work_dir 一定在 exec_dir 内（resume 不再 fork），直接 rmtree exec_dir。
- **取消杀进程组而非单进程**：`start_new_session=True` + `os.killpg(getpgid(pid), sig)`。
  bash/pi 会派生子进程（sleep、模型 CLI），单杀 shell 会让孙子成孤儿继续占 stdout 管道，
  导致 `readline` 不返回 EOF、取消迟迟不生效。
- **孙子进程占管道的 second-chance**：proc 已退出但 reader 未送 EOF 时，给 2s 宽限再 break，
  否则环节会永久挂住。取消分支则直接 SIGKILL + break。
- **StreamReader limit=64MB**：pi `--mode json` 单行可能是 read 大文件的完整结果，
  默认 64KB 会抛 "chunk is longer than limit" 永久挂死 reader。改这个值要谨慎。
- **`_clean_env` 剥离 venv 变量**：服务端自己跑在 uv venv 里，若不剥离 `VIRTUAL_ENV`/
  `PYTHONPATH`/`UV_*`，会污染 workflow 自己的 `uv run --project <wf>` 环境。
- **concurrency 信号量在标记 running 前获取**：排队期间环节保持 pending，UI 如实反映"尚未真正开始"。两层（per-type 全局 + per-stage）叠加，先获取 per-stage 再获取 per-type，释放相反。per-type 在启动时按 `config.json` 预创建；per-stage 首次使用按需创建。两者容量均首次创建固定，改任一配置要重启服务端。
- **logs.json 每次变更原子重写**（不是追加），始终是有效快照。resume 时先加载既有记录。
- **SSE offset 对齐**：客户端必须用 `GET /logs` 返回的 `size` 作 `subscribeLogs` 的 offset，
  否则历史与增量会重复或丢失。
- **agent 环节单环节日志不写 header**（命令在左栏 prompt 区体现），但 `execution.log` 保留 header。
- **`id` 写在 yaml 里会被忽略**：`workflow_manager._parse` 强制 `raw["id"]=workflow_id`（文件夹名权威）。
- **`stage_range` 空列表报错**（"must not be empty"）；必须连续；省略=全部。
- **pi 必须用 `--mode json`**：服务端靠 `PiEventFormatter` 解析事件流输出实时进度日志；
  若改用其它 mode，日志会静默直到结束（"is it stuck?"）。
- **agent stage 的 `model` 应写完整 `"<provider>/<model_id>"`**：裸 model id（如 `glm-5.2[1m]`）
  在多个 provider 重名时，pi 会解析到 `models.json` 中列表首个匹配的 provider，可能命中配额
  耗尽/失效的那个（实测：裸 `glm-5.2[1m]` 命中 `Volcengine Agent Plan`（配额耗尽 429），而
  `Volcengine Coding Plan/glm-5.2[1m]` 或省略 `model` 走 `defaultProvider` 才正常）。省略 `model`
  字段则用 pi 的 `defaultProvider`+`defaultModel`（`~/.pi/agent/settings.json`），最稳妥。
- **pi 失败仍返回退出码 0**：当模型 API 调用失败且 auto-retry 耗尽（如 429 配额超限），pi 进程
  仍以退出码 0 结束。`PiEventFormatter` 通过 `auto_retry_end{success:false}` / `agent_end{willRetry:false}`
  + `message.stopReason=="error"` 检测此情况，置 `agent_failed=True`；`_run_stage` 在 returncode==0
  时也会检查该标志并抛 `StageExecutionError`，避免误判 "completed" 但无产出。日志会显示
  `⚠ API error: ...` 与 `✗ retry exhausted: ...`。
- **`engine` 字段**：目前仅实现 `pi`；其它值抛 `StageExecutionError`（"unknown agent engine"）。
  预留扩展点。
- **客户端 tsconfig `exactOptionalPropertyTypes`**：构造可选属性对象时不能写 `x: undefined`，
  要用条件展开 `...(cond ? {x: val} : {})`（见 `hooks.ts` 的 `useResumeExecution`）。
- **dev 模式保留服务端**：`main.js` 的 `before-quit` 在 `--dev` 下不杀服务端，方便客户端重启。
- **docs/redoc/openapi 已禁用**：别指望 `/docs` 调试 API，看本文 §7 或 `routes.py`。
- **workflow.yaml 保存用 ruamel round-trip**：`PUT /api/workflows/{id}` 经
  `WorkflowManager.save` 用 ruamel.yaml（`typ='rt'`，`indent(mapping=2, sequence=4,
  offset=2)`）读写，**保留原有注释/格式**。stages 按 `id` 原地更新（type 变更时先清
  type-specific keys）；None 字段从 yaml 删除键而非写空值（`_set_or_del`）。Pydantic
  校验仍用 `model_validate`（接受 CommentedMap，但 save 先用纯 dict 校验再 round-trip
  原文件）。客户端提交体**不要带 `dir`/`id` 字段**（`extra="forbid"` 会拒）。

---

## 12. 示例工作流 `subtitle_summary`（编写新工作流的模板）

位于 `samples/workflows/subtitle_summary/`：

- `workflow.yaml`：4 个环节（extract_text[script] → raw_record[agent] → summary[agent]
  → abstract[agent]）。`execution_title: "${{ up_name }} - ${{ subtitle_path | stem }}"` 让执行列表
  以 "up名 - 标题（去后缀名）" 作显示名。`inputs` 声明 `subtitle_path` 供前端预填。
- `extract_text.py`（script 环节范例）：
  - cwd=work/，直接 `open("context.json")` 读 `subtitle_path`。
  - 解析 json（B站 body 数组）/ ass（Dialogue 行，去 `{\...}` 样式）。
  - 输出 `extracted.txt`（每句一行）。
  - 推导 up_name/title（同名 `.meta.json` → 字幕内元数据 → 文件名兜底）。
  - **原子写更新 context.json**：追加 `up_name`/`title`/`paths`（基目录 `~/video_summaries` 写死）。
- `*.agent.md`（agent 环节范例）：
  - cwd=work/，pi 默认带 read/bash/edit/write 工具。
  - prompt 用 `${{ title }}`/`${{ up_name }}`/`${{ paths.raw }}` 注入元数据与输出路径。
  - **只读 context.json + 写产物文件，不改 context.json**（避免 LLM 破坏共享字典）。
  - 可在 yaml 设 `model`/`thinking`/`concurrency`。

**写新工作流的要点**：放一个文件夹到 `~/.my_workflow/workflows/<id>/`，含 `workflow.yaml`
（必填 name + stages）+ `pyproject.toml`（uv project，script 环节用）+ 脚本/prompt。
重启或刷新即被发现。阶段间靠 context.json + work/ 文件协作，约定由作者设计。

---

## 13. 「改 X 找哪个文件」速查

| 要改的东西 | 文件 |
|---|---|
| 加/改 API 端点 | `server/app/api/routes.py` |
| 执行引擎逻辑（并发/取消/恢复/子进程） | `server/app/execution_manager.py` |
| 加新环节类型 | `execution_manager._build_cmd`（加 match 分支）+ `models.py` 的 `StageType` + `workflow_manager._validate_stage_fields` |
| 数据模型 / state.json 格式 | `server/app/models.py`（同步改 `client/src/api/types.ts`） |
| 模板渲染 / context.json | `server/app/context.py` |
| workflow 加载/校验/保存（保留注释） | `server/app/workflow_manager.py` |
| pi 事件日志格式 | `server/app/pi_events.py` |
| SSE 流逻辑 | `server/app/log_streamer.py` |
| 异常/错误码 | `server/app/errors.py` + `routes.py` 异常处理 |
| 日志配置 | `server/app/logging_config.py` |
| 服务端配置/环境变量 | `server/app/config.py`（环境变量；新增 `root`/`settings_path` 字段） |
| 用户设置文件（per-type 并发等） | `server/app/settings.py`（`UserSettings`，加载 `~/.my_workflow/config.json`） |
| 客户端 HTTP 封装 | `client/src/api/client.ts` |
| 客户端 React Query hooks | `client/src/api/hooks.ts` |
| 客户端 TS 类型 | `client/src/api/types.ts` |
| 客户端 UI 状态（筛选/toast/确认） | `client/src/store/ui.ts` |
| Electron 主进程（拉起服务端/代理/CSP） | `client/main.js` |
| preload 桥接 | `client/preload.js` |
| 路由表 | `client/src/App.tsx` |
| 执行详情页 | `client/src/components/execution-detail/ExecutionDetail.tsx` |
| 工作流详情/编辑页（查看·编辑双模式 + stage accordion） | `client/src/components/workflows/WorkflowDetail.tsx`（+ `WorkflowStageEditor.tsx` / `WorkflowInputsEditor.tsx`） |
| 新建执行页（批量表格） | `client/src/components/new-execution/BatchExecution.tsx` |
| Bilibili 主页（cookie/搜索/收藏） | `client/src/components/bilibili/BiliHome.tsx` |
| Bilibili 投稿视频列表 | `client/src/components/bilibili/UserVideos.tsx` |
| Bilibili SDK（WBI/user/video/subtitle/ass/chrome cookie） | `bilibili-sdk/src/*.ts` |
| Bilibili IPC 处理器 + 持久化 | `client/main.js`（`bili:*` 系列） |
| 全局样式 | `client/src/styles.css` |
| 示例工作流 | `samples/workflows/subtitle_summary/` |
| 安装脚本/launchd | `scripts/install.sh` |

---

## 14. Git 现状（截至撰写时）

- 分支：`main`。3 个 commit：Initial commit → 跨执行并发上限(concurrency) →
  执行显示名(execution_title 模板)。
- `.gitignore` 忽略 `.venv`/`node_modules`/`dist`/`__pycache__` 等。

---

*本文由代码探索生成，与 `docs/design.md` 互为补充。设计意图与取舍看 design.md，
代码地图与易踩坑点看本文。*
