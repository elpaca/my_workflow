# 设计文档：MyWorkflow - 通用工作流编排执行软件

> 本文档是项目的权威设计参考，覆盖架构、数据模型、执行引擎、API、客户端与未来扩展。
> **定位**：本软件是一个**本地通用工作流编排与执行引擎**。视频字幕摘要（`subtitle_summary`）仅是一个示例工作流，用于验证引擎能力，不是软件本身的目的。

---

## 目录

1. [项目概述](#1-项目概述)
2. [设计目标与原则](#2-设计目标与原则)
3. [系统架构](#3-系统架构)
4. [目录与路径约定](#4-目录与路径约定)
5. [技术栈](#5-技术栈)
6. [核心概念](#6-核心概念)
7. [工作流配置 workflow.yaml](#7-工作流配置-workflowyaml)
8. [阶段执行模型](#8-阶段执行模型)
9. [执行引擎（asyncio）](#9-执行引擎asyncio)
10. [状态管理与持久化](#10-状态管理与持久化)
11. [日志体系](#11-日志体系)
12. [异常处理与错误模型](#12-异常处理与错误模型)
13. [API 设计](#13-api-设计)
14. [客户端设计](#14-客户端设计)
15. [配置](#15-配置)
16. [示例工作流 subtitle_summary](#16-示例工作流-subtitle_summary)
17. [Phase 2 扩展（全部客户端侧）](#17-phase-2-扩展全部客户端侧)
18. [工程实践与可维护性](#18-工程实践与可维护性)
19. [安全考量](#19-安全考量)
20. [Phase 1（MVP）范围与验收标准](#20-phase-1mvp范围与验收标准)

---

## 1. 项目概述

### 1.1 是什么

一个运行在 macOS 上的**本地应用**，由 Python 服务端 + Electron 客户端组成。用户可以把任意"文件夹 + 配置 + 脚本/Agent"定义为一套工作流，可视化编排并执行；每次执行获得独立工作目录，环节按序运行，支持只跑连续一段。

### 1.2 解决什么

- 让多步骤的脚本/LLM-Agent 流水线可以被**可视化编排、参数化、可复现地执行**，而不必每次手敲命令。
- 执行过程可观测（实时日志、状态流转、产物浏览），可中断，可重跑。
- 面向本地单用户，无需部署到云端。

### 1.3 阶段划分

| 阶段 | 范围 | 归属 |
|---|---|---|
| **Phase 1（MVP）** | 工作流编排 + 单个执行 + 可视化客户端 + 日志/状态 | 服务端 + 客户端 |
| **Phase 2** | B站投稿浏览/批量下载字幕、定时监控、macOS 通知、单执行多输入（表格） | **全部客户端** |

> Phase 2 的所有新功能都在客户端实现，服务端保持通用、无业务知识。B站下载不是一种阶段类型，而是客户端通过"下载字幕 -> 对每个字幕调用新建执行 API"完成批量。

---

## 2. 设计目标与原则

1. **通用性**：引擎对工作流内容零假设。工作流 = 一个文件夹（uv project）+ `workflow.yaml` + 若干脚本/Agent prompt。环节类型可扩展。
2. **可靠性**：完善日志、异常完整调用栈、状态落盘、崩溃后可恢复（中断的执行被标记为 failed）。
3. **可维护性 / 可读性 / 优雅**：高版本 Python、全量类型标注、Pydantic v2、`match` 分发、`pathlib`；模块职责单一。
4. **asyncio 优先**：执行引擎采用 **asyncio 单事件循环**模型，每个执行一个 `asyncio.Task`，子进程以 `create_subprocess_exec` 异步执行、流式读取 stdout；单线程无锁、代码路径直白、易调试、易排查。
5. **本地优先**：仅监听 `127.0.0.1`；客户端自管服务端生命周期。
6. **配置即文件**：工作流是磁盘上的真实文件夹，用户可用自己的编辑器直接改；客户端编排只是另一种编辑途径。

---

## 3. 系统架构

```
┌──────────────────────────────┐     HTTP REST + SSE      ┌───────────────────────────────────┐
│      客户端 (Electron)        │ ───────────────────────► │        服务端 (Python/FastAPI)     │
│  macOS 原生壳 + SPA           │ ◄─────────────────────── │  通用工作流编排/执行引擎            │
│  · 探测/拉起/管理服务端        │                          │  · 发现/加载 workflow              │
│  · 工作流编排 UI              │                          │  · asyncio 执行引擎            │
│  · 执行/日志/产物浏览         │                          │  · context.json 共享字典           │
│  · (Phase 2) B站/定时/通知    │                          │  · 状态持久化 + 恢复               │
└──────────────────────────────┘                          └───────────────────────────────────┘
                                                                       │
                                ┌──────────────────────────────────────┼─────────────────────────┐
                                ▼                                       ▼                         ▼
                  ~/.my_workflow/workflows/              ~/.my_workflow/executions/{id}/        各环节自定义输出
                  <workflow_id>/  (uv project)           work/ logs/ state.json                 (如 ~/video_summaries/)
                  workflow.yaml + 脚本 + agent prompt    work/ (含 context.json)               (写死在脚本/prompt 中)
                                                          (独立工作目录)
```

- 客户端与服务端解耦，仅通过 HTTP API 通信。
- 服务端不感知 B站、定时、通知等业务概念。
- 每个工作流是一个独立 uv project（自带 `pyproject.toml`），脚本环节用 `uv run --project <workflow_dir>` 在该环境内执行。

---

## 4. 目录与路径约定

### 4.1 仓库目录

```
my_workflow/
├── server/                  # Python 服务端（一个 uv project）
│   ├── pyproject.toml
│   ├── app/
│   │   ├── __init__.py
│   │   ├── __main__.py      # uvicorn 入口
│   │   ├── config.py
│   │   ├── logging_config.py
│   │   ├── models.py
│   │   ├── errors.py
│   │   ├── context.py       # context.json 读写 + 模板渲染
│   │   ├── workflow_manager.py
│   │   ├── execution_manager.py
│   │   ├── log_streamer.py
│   │   ├── main.py          # FastAPI app 工厂
│   │   └── api/routes.py
├── samples/                 # 内置示例工作流（运行安装脚本时拷贝到用户目录）
│   └── workflows/
│       └── subtitle_summary/
├── client/                  # Electron 客户端
│   ├── package.json
│   ├── main.js
│   ├── preload.js
│   └── renderer/
├── docs/                    # 文档（本文件所在）
└── scripts/                 # install.sh（拷贝示例工作流）、launchagent 安装脚本等
```

### 4.2 运行时目录（用户家目录下）

```
~/.my_workflow/
├── config.json                      # 用户可编辑运行时设置（并发上限等，见 §15）
├── workflows/                       # 工作流编排配置目录（用户可编辑）
│   └── <workflow_id>/               # 一个文件夹 = 一套工作流 = 一个 uv project
│       ├── pyproject.toml
│       ├── workflow.yaml
│       └── ...脚本/agent prompt
├── executions/                      # 执行工作目录
│   └── {execution_id}/
│       ├── work/                    # 该次执行的 cwd；环节间通过此处文件 + context.json 协作
│       │   └── context.json         # 共享字典（位于 work/ 内，阶段间信息唯一通道）
│       ├── logs/
│       │   ├── execution.log        # 合并日志
│       │   └── {stage_id}.log       # 各环节日志
│       └── state.json               # 状态快照
└── logs/
    └── server.log                   # 服务端日志（轮转）
```

### 4.3 工作流文件夹与 id

- 每个 workflow 是 `~/.my_workflow/workflows/` 下的一个子文件夹，**文件夹名即 workflow 的唯一 id**（如 `subtitle_summary`）。
- 客户端保存（编排）工作流时，**原地写回该文件夹**，不新建、不复制、不做版本快照（本软件不负责工作流版本管理；如需版本化由用户自行用 git 等外部工具处理）。
- 服务端对文件夹名无强制要求：任何含合法 `workflow.yaml` 的子文件夹都会被发现。
- **id 与 name**：`id`（文件夹名）是唯一标识符，`name`（`workflow.yaml` 内，必填）是展示名；二者不必相同（如 id=`subtitle_summary`、name=`字幕摘要`）。客户端显示时**优先展示 name，其次展示 id**（name 作主标题，id 作次级标注）。
- 内置示例位于仓库顶层 `samples/workflows/`（不在主程序内）；**运行安装脚本**时拷贝到 `~/.my_workflow/workflows/`。

### 4.4 执行目录

- 路径固定为 `~/.my_workflow/executions/{execution_id}/`。
- `execution_id` = `<workflow_id>_<YYYYMMDD_HHMMSS>_<6位随机hex>`，如 `subtitle_summary_20260802_153000_a1b2c3`（可读且唯一）。
- `work/` 是所有环节的 `cwd`；环节产出的中间文件放这里，最终产物由各环节自行决定写入位置（如 `~/video_summaries/...`）。
- `context.json` 位于 `work/` 内（`executions/{id}/work/context.json`），是阶段间结构化信息传递的唯一通道；环节 cwd 即 `work/`，故直接读 `context.json` 即可。
- `logs/` 仅存该执行相关的子进程输出与服务端执行日志。

---

## 5. 技术栈

### 5.1 服务端

| 项 | 选型 | 说明 |
|---|---|---|
| 语言 | **Python ≥ 3.12**（uv 自动安装管理） | `match`、`pathlib`、`tomllib`、`type` 语句、`typing.override/Self` 等 |
| Web 框架 | **FastAPI**（ASGI） | 原生 asyncio |
| ASGI 服务器 | **uvicorn** | 纯 Python、单事件循环；SSE 走 `async` generator + `StreamingResponse` |
| 数据校验 | Pydantic v2 | 在路由中手动校验请求体 |
| 模板替换 | **Jinja2** | `run` 命令 / agent prompt 中替换 `context.json` 变量 |
| 配置 | PyYAML | 解析 `workflow.yaml` |
| 并发模型 | **asyncio** | 每个执行一个 `asyncio.Task`；单线程无锁，状态读写无需加锁 |
| 子进程 | `asyncio.create_subprocess_exec` | 非阻塞，`await` 逐行读 stdout 写日志 |
| 包管理 | uv | 服务端自身 `package=false`，仅管理依赖 |
| 日志 | stdlib `logging` + `dictConfig` | 轮转文件 + 控制台，异常完整栈，含任务名 |

> **采用 asyncio**：执行引擎、API、SSE 全部基于 asyncio。uvicorn 单事件循环处理并发请求；每个执行在独立 `asyncio.Task` 中以 `create_subprocess_exec` 异步跑子进程、`await` 流式读 stdout。单线程无锁、调用栈清晰、易排查。

### 5.2 客户端

| 项 | 选型 |
|---|---|
| 壳 | Electron（Node 24） |
| UI 框架 | **React 18 + TypeScript**（Vite 构建，声明式渲染取代手写 DOM） |
| 服务端状态 | **TanStack Query (React Query)**（缓存/失效/轮询/去重/竞态自动处理） |
| 客户端 UI 状态 | **Zustand**（筛选条件、toast、确认框等轻量状态） |
| 路由 | React Router（hash 模式） |
| 通信 | 经主进程代理 HTTP（规避 CORS/mixed-content）；SSE 日志同理转发 |

### 5.3 Agent 执行

- 阶段类型 `agent`（引擎可选，默认 `pi`）通过 `pi --mode json "<rendered prompt>" --no-session --approve [--model ...] [--thinking ...]` 非交互执行，`cwd = work/`。pi 默认带 read/bash/edit/write 工具，可在工作目录内读写文件、读取 `context.json`。`--mode json` 把 pi 内部事件（工具调用 / 文本生成 / 思考）逐条实时流式输出到 stdout，服务端解析后转成精简人话写入日志，使 agent 环节进度实时可见（见 §11.2）。
- `engine` 字段预留扩展（未来可接其它 CLI agent）；MVP 仅实现 `pi`。

---

## 6. 核心概念

### 6.1 Workflow（工作流）

- 一个文件夹（uv project）+ `workflow.yaml`。
- 由若干 **Stage** 顺序组成。

### 6.2 Stage（环节）

- 工作流中的一步，`type ∈ {script, bash, agent}`。
- `script`：在 workflow 的 uv 环境内运行一个 python 文件。
- `bash`：运行任意 bash 命令。
- `agent`：以 prompt 文件内容驱动 AI agent 执行（引擎可选，默认 `pi`）。
- 环节之间**无显式连线**：通过共享的 `context.json`（结构化字典）与 `work/` 内的文件协作；约定由工作流作者负责。

### 6.3 Execution（执行）

- 一次工作流的运行实例，拥有独立 `work/` 与 `context.json`。
- 可带 `stage_range`（**stage id 名单**，需为工作流中的连续子序列）只跑一段；不在名单中的环节状态为 `skipped`。
- 输入是**自由 key-value**（`dict[str, str]`），写入 `context.json`；可从任意环节开始、结束。

### 6.4 生命周期

```
Execution: pending -> running -> (completed | failed | cancelled)

Stage in Execution:
    skipped                                   # 不在 stage_range 名单中，直接跳过
  | (pending -> running -> (completed | failed | cancelled))   # 在名单中，正常流转
```

- 非选中环节**直接**为 `skipped`，不进入 pending/running 流程。
- 选中环节：`pending` -> `running` -> 终态（`completed` / `failed` / `cancelled`）。

---

## 7. 工作流配置 workflow.yaml

### 7.1 Schema

```yaml
# id 不在 yaml 中声明——它就是 workflow 文件夹名（唯一标识符）。
name: 字幕摘要                       # 展示名（必填）；客户端显示时作为主标题
description: B站长视频字幕摘要       # 供客户端展示（选填）
version: "1.0"                       # 选填
inputs:                              # 默认输入键列表（选填）；仅供前端新建执行时预填，不校验
  - key: subtitle_path               # 输入键名（必填）
    # value: ""                      # 选填，默认值（预填入 value 输入框）
    description: json/ass 字幕文件路径  # 选填，UI 提示
stages:                              # 必填，顺序数组
  - id: extract_text                 # 环节唯一 id（必填）
    name: 提取纯文本                  # 展示名
    type: script                     # script | bash | agent
    script: extract_text.py          # type=script：workflow 目录内的 python 文件
  - id: raw_record
    name: 原始对话记录
    type: agent                      # type=agent；engine 可选，默认 pi
    # engine: pi                     #   agent 引擎，默认 pi
    prompt: raw_record.agent.md      # workflow 目录内的 prompt 文件（支持 ${{ var }} 替换）
    # model: ...                     # 选填，覆盖默认模型
    # thinking: ...                  # 选填，off|minimal|low|medium|high|xhigh|max
    # concurrency: 3                 # 选填，跨执行并发上限（批量执行时限同一环节最多并行数）
  - id: summary
    type: agent
    prompt: summary.agent.md
  - id: abstract
    type: agent
    prompt: abstract.agent.md
  # bash 类型示例：
  # - id: clean
  #   type: bash
  #   run: rm -f ${{ work_dir }}/*.tmp     # 任意 bash 命令，支持 ${{ var }} 替换
```

#### 7.1.1 Workflow 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | - | 不在 yaml 声明；= workflow 文件夹名（唯一标识符） |
| `name` | 是 | 展示名；客户端显示的主标题 |
| `description` | 否 | 供客户端展示 |
| `version` | 否 | 版本号 |
| `execution_title` | 否 | 执行显示名模板（Jinja `${{ }}`），创建执行时针对 `context.json`（含 inputs）渲染，结果存入 `ExecutionState.title` 作为执行列表/详情的可辨识名称；未设置或渲染失败时回退显示执行 id。例：`${{ subtitle_path | basename }}` |
| `inputs` | 否 | 默认输入键列表（见 §7.1.2） |
| `stages` | 是 | 顺序环节数组 |

#### 7.1.2 inputs（默认输入键列表）

- **用途**：仅供前端「新建执行」时**预填 key**，避免用户手写常见输入键；**不参与校验**。
- 执行输入仍是自由 key-value（写入 `context.json`），用户可增删改任意行、可不填。
- 每项为 `{ key, value?, description? }`：`key` 必填，`value`/`description` 选填。
- 示例：
  ```yaml
  inputs:
    - key: subtitle_path
      description: json/ass 字幕文件路径
  ```

### 7.2 设计要点

- **可选声明 `inputs`**：执行可从任意环节开始，输入仍是创建执行时自由 key-value（写入 `context.json`），不强制 schema。`workflow.yaml` 可选声明默认输入键列表，**仅用于前端新建执行时预填 key**（避免用户手写），不参与校验；用户可增删改任意行（见 §7.1.2）。
- **不声明 `result_dir`**：最终产物路径由各环节**在自己的脚本/Agent prompt 中写死**，不是通用配置项。
- **环节间协作**：通过 `context.json`（结构化字典）+ `work/` 内文件（大块内容）约定，由工作流作者设计。

### 7.3 Stage 字段

| 字段 | 适用类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | 全部 | 是 | 环节唯一标识 |
| `name` | 全部 | 否 | 展示名 |
| `type` | 全部 | 是 | `script` / `bash` / `agent` |
| `script` | script | 是 | workflow 目录内的 python 文件名（脚本自行读取 `context.json`） |
| `run` | bash | 是 | 任意 bash 命令，支持 `${{ var }}` 变量替换 |
| `prompt` | agent | 是 | workflow 目录内的 prompt 文件名，支持 `${{ var }}` 替换 |
| `engine` | agent | 否 | agent 引擎，默认 `pi` |
| `model` | agent | 否 | 覆盖默认模型 |
| `thinking` | agent | 否 | 思考强度 |
| `concurrency` | 全部 | 否 | 该环节的跨执行并发上限（正整数）。同一工作流的多个执行并行时，本环节最多同时运行 N 个。与全局的 per-type 并发上限（§8.7，配置在 `config.json`）叠加生效。未设置则不限 |
| `description` | 全部 | 否 | 说明 |

### 7.4 类型扩展性

- `execution_manager` 用 `match stage.type` 分发；新增类型只需加一个分支与一个 `_run_<type>` 方法。
- **不会**新增 `bilibili_download` 之类业务阶段类型——下载等业务由客户端完成（见 §17）。

---

## 8. 阶段执行模型

### 8.1 context.json（共享字典，阶段间信息唯一通道）

执行创建时，服务端在 `executions/{id}/work/context.json` 写入初始字典（位于 `work/` 内，环节 cwd 即 `work/`，故直接读 `context.json`）：

```json
{
  "execution_id": "subtitle_summary_20260802_153000_a1b2c3",
  "workflow_id": "subtitle_summary",
  "workflow_name": "subtitle_summary",
  "work_dir": "/Users/.../.my_workflow/executions/subtitle_summary_20260802_153000_a1b2c3/work",
  "exec_dir": "/Users/.../.my_workflow/executions/subtitle_summary_20260802_153000_a1b2c3",
  "subtitle_path": "/path/to/sub.json",
  "created_at": "2026-08-02T15:30:00"
}
```

- **inputs 以顶层键写入**（如 `subtitle_path`）；环节产出的结构化数据（`up_name`、`title`、`paths` 等）也作为顶层键追加。`context.json` 即一个扁平字典，承载 execution 元数据 + inputs + 各环节产出。
- **不再使用环境变量**在阶段间传递信息；`context.json` 是唯一通道。
- 每个环节执行前，服务端读取当前 `context.json` 用于模板渲染（见 §8.2）。
- **脚本/bash 环节**负责更新 `context.json`（读-改-写，原子写：写临时文件再 `os.replace`），向字典追加下游需要的结构化数据（如 `up_name`、`title`、`paths`）。
- **agent 环节**主要**读取** `context.json`（经替换或 read 工具）并写产物文件；一般不修改 `context.json`，避免 LLM 破坏共享字典。
- `context.json` 存**结构化数据**（字典/标量/路径）；大块文本内容（如 `extracted.txt`）仍存为 `work/` 内文件，不放 `context.json`。

### 8.2 变量替换（run 命令 / agent prompt）

为避免环节内部重复解析 `context.json`，`bash` 的 `run` 命令与 `agent` 的 prompt 文件支持对 `context.json` 中的变量做**模板替换**。

**语法**：`${{ key }}`（支持点路径，如 `${{ paths.raw }}`）。

> 选用 `${{ }}`（GitHub Actions 风格）而非 `{{ }}`，避免与 markdown/JSON 中的花括号冲突，降低误替换。

**实现**：Jinja2，自定义定界符：

```python
env = jinja2.Environment(
    variable_start_string="${{",
    variable_end_string="}}",
    undefined=jinja2.StrictUndefined,   # 缺失变量即报错（可靠性）
    autoescape=False,
)
```

**可靠性 / 转义**：
- **缺失变量报错**：`StrictUndefined` 使任何引用了 `context.json` 中不存在键的模板在渲染时抛 `UndefinedError`，引擎捕获后以清晰错误失败该环节（而非静默插入空串）。
- **shell 安全**：提供 `quote` 过滤器（`shlex.quote`），用于 `run` 命令中的路径，避免空格/特殊字符破坏命令：
  
  ```
  run: python process.py --subtitle ${{ subtitle_path | quote }}
  ```
- **路径取文件名**：提供 `basename` 过滤器（`os.path.basename`），取路径末尾文件名，常用于 `execution_title` 模板生成可读的执行显示名：`${{ subtitle_path | basename }}`。
- **字面量转义**：需在内容中保留字面 `${{ }}` 时，用 `{% raw %}...{% endraw %}` 包裹（block 定界符保持默认 `{% %}`）。
- **替换时机**：每个环节执行**前**，服务端读取当前 `context.json` 并渲染该环节的 `run`/`prompt` 模板；因此上游环节写入 `context.json` 的值可被下游模板引用。`execution_title` 模板在执行创建时（初始 `context.json` 写入后）渲染一次。

**适用范围**：
- `bash` 类型的 `run` 字段：渲染后经 `bash -c` 执行。
- `agent` 类型的 `prompt` 文件：渲染后作为 agent（默认 `pi --mode json`）的参数。
- `script` 类型（python 文件名）不参与替换；该脚本自行读取 `context.json`。

### 8.3 阶段间通信

- **结构化数据** → `context.json`（脚本更新，下游经替换或读取使用）。
- **大块文本/产物** → `work/` 内文件（如 `extracted.txt`、`raw.md`）。
- 无服务端介入的数据传递；约定由工作流作者在脚本/prompt 中定义。

### 8.4 各类型执行方式

**script（python 文件）**
```
uv run --project <workflow_dir> -- python <workflow_dir>/<script>
```
- `cwd = work/`，脚本内相对路径落到工作目录。
- 脚本自行读取 `context.json`（位于 `work/` 内，cwd 即 `work/`，直接 `open("context.json")`）。

**bash（任意 bash 命令）**
- 渲染 `run` 模板（替换 `context.json` 变量），以 `bash -c "<rendered cmd>"` 执行，`cwd = work/`。
- 适合不需要 uv 环境的 shell 操作（文件处理、调用系统命令等）；若需 workflow 的 uv 环境，可在命令内显式 `uv run --project <wf> ...`。

**agent（AI agent，默认 pi）**
- 读取 `<workflow_dir>/<prompt>`，渲染（替换变量），按 `engine`（默认 `pi`）执行：
  ```
  pi --mode json "<rendered prompt>" --no-session --approve [--model M] [--thinking T]
  ```
- `cwd = work/`；stdout/stderr 合并捕获写日志。
- `engine` 预留扩展；MVP 仅实现 `pi`。

> **成功/失败判定**：所有类型均以子进程**返回码**为准——`0` 为成功（`completed`），非 `0` 为失败（`failed`）。失败时，该环节日志（`logs/{stage_id}.log`）保留完整子进程输出，客户端可在执行详情中查看该环节日志了解出错原因。

### 8.5 stage_range（stage id 名单）

- `POST /api/executions` 可选 `stage_range: list[str]`——**stage id 名单**。
- 名单中的环节按工作流定义顺序执行；不在名单中的环节置 `skipped`。
- 校验（可靠性）：名单中所有 id 必须存在于工作流；且必须是工作流 stages 的**连续子序列**，否则 422。
- 省略 = 执行全部环节。
- 从非首环节开始时，工作目录为空、`context.json` 仅有初始字段，需由用户在 inputs 中提供该起始环节所需内容（或该环节本身不依赖上游产出）。

### 8.6 单执行单输入

- MVP：一次创建一个执行、一组 inputs。
- 批量执行由客户端循环调用 `POST /api/executions` 实现（见 §17）。
- 单执行多输入为 Phase 2 表格功能，暂不实现。

### 8.7 跨执行并发限制（两层叠加）

批量启动数十个执行时，数十个环节会同时调用下游资源（如 agent 调用 LLM API），易触发供应商并发/速率限制。并发控制分**两层**，叠加生效，均用**共享 `asyncio.Semaphore`** 实现，且都在标记环节 `running` **之前**获取——排队期间环节保持 `pending`，UI 如实反映“尚未真正开始”。

**Layer 1：per-type 全局并发上限**（配置在 `~/.my_workflow/config.json`，见 §15）
- 按环节**类型**（`script`/`bash`/`agent`）限流，**跨所有工作流/执行**全局生效。例如 `agent: 8` 表示任意时刻最多 8 个 agent 环节同时运行，无论它们属于哪个工作流。
- **初衷**：LLM 端点的并发/速率限制与“是哪个工作流发的请求”无关，需要一个不绑定具体环节的全局护栏。默认 `agent: 8`；`script`/`bash` 默认不限（本地 CPU/IO 密集，通常无需限）。
- **配置**：`config.json` 的 `concurrency.by_type`，形如 `{"agent": 8, "script": null, "bash": null}`（`null` = 不限）。

**Layer 2：per-stage 环节并发上限**（配置在 `workflow.yaml` 的 `concurrency` 字段）
- 按 `(workflow_id, stage_id)` 限流：同一工作流的多个执行并行时，该环节最多同时有 N 个在执行。比 per-type 更细，针对某个敏感环节单独收紧。

**叠加语义**：两者同时设置时，一个环节需**先**拿到 per-stage 信号量（更具体/更严格），**再**拿到 per-type 信号量（全局），才能运行；释放顺序相反。先获取更具体的信号量，使排在本地名额后面的环节不会占着全局名额（其它工作流的同类环节本可使用）。两者中较紧的那个决定实际并发度。任一层未设置则跳过该层。

**生命周期**：两层信号量容量都在创建时固定——per-type 在服务端启动时按 `config.json` 预创建，per-stage 在首次使用时按需创建并缓存。修改任一配置需**重启服务端**生效（配置变更频率低，无需热重载）。

---

## 9. 执行引擎（asyncio）

### 9.1 并发模型

- **基于 asyncio 单事件循环**。每个执行在独立 **`asyncio.Task`** 中运行；环节在执行内**顺序** `await` 执行。
- 子进程用 `asyncio.create_subprocess_exec`（非阻塞），`await` 逐行读 `stdout` 写日志。
- `ExecutionManager` 维护：
  - `_executions: dict[str, ExecutionState]` -- 权威状态
  - `_tasks: dict[str, asyncio.Task]` -- 执行任务
  - `_procs: dict[str, asyncio.subprocess.Process]` -- 当前子进程（供取消）
  - `_cancel_flags: set[str]` -- 取消标志
  - `_semaphores: dict[(workflow_id, stage_id), asyncio.Semaphore]` -- per-stage 跨执行并发信号量（Layer 2，见 §8.7）
  - `_type_semaphores: dict[stage_type, asyncio.Semaphore]` -- per-type 全局并发信号量（Layer 1，见 §8.7），启动时按 `config.json` 预创建
  - 无需锁：单线程事件循环，同步代码段（不含 `await`）天然原子。
- uvicorn 单事件循环处理 HTTP 请求；SSE 为 `async` generator + `StreamingResponse`，以 `asyncio.sleep` 轮询日志文件，不占用线程。

### 9.2 单个环节执行（伪代码）

```python
def _run_stage(self, exec_id: str, stage: WorkflowStage, ...):
    ctx = self.context.read(exec_id)                 # 读当前 context.json
    cmd = self._build_cmd(stage, wf_dir, ctx)        # match stage.type；渲染模板
    log_files = open_logs(exec_id, stage.id)
    proc = await asyncio.create_subprocess_exec(*cmd, cwd=work_dir,
                            stdout=PIPE, stderr=STDOUT)
    self._procs[exec_id] = proc
    try:
        while True:
            try:
                line = await asyncio.wait_for(       # 带超时地 await 逐行读
                    read_line(proc), timeout=HEARTBEAT_INTERVAL)
            except asyncio.TimeoutError:
                write_logs(log_files, heartbeat)     # 静默时写心跳
                continue
            if not line:
                break                                # EOF
            write_logs(log_files, line)
        await proc.wait()
    finally:
        self._procs.pop(exec_id, None)
    if proc.returncode != 0:
        if exec_id in self._cancel_flags:
            raise StageCancelled(stage.id)
        raise StageExecutionError(stage.id, proc.returncode, tail)
```

### 9.3 取消

- `async cancel(exec_id)`：
  1. `_cancel_flags.add(exec_id)`；
  2. 取当前子进程，用 `os.killpg` 向其**进程组**发 `SIGTERM`（子进程以 `start_new_session=True` 启动，自身即进程组 leader），`await asyncio.wait_for(proc.wait(), 5)` 超时则 `SIGKILL`；
     - 杀进程组而非单个子进程：`bash -c`/`pi` 会派生子进程（如 `sleep`、模型 CLI），单杀 shell 会令子进程成孤儿并继续占用 stdout 管道，导致 `await proc.stdout.readline()` 不返回 EOF、取消迟迟不生效。
  3. 执行 Task 感知 returncode≠0 + cancel 标志，置执行 `cancelled`、当前环节 `cancelled`。
- 不可取消已完成的执行（返回 409）。

### 9.4 启动恢复

- 服务端启动时扫描 `~/.my_workflow/executions/`，加载各 `state.json`。
- 处于 `running` / `pending` 的执行标记为 `failed`，error 记 "Interrupted (server restart)"，保留现场以便排查。

### 9.5 协程安全

- 单事件循环、单线程：同步代码段（不含 `await`）天然原子，`_executions` 读写与 `state.json` 落盘无需加锁。
- 子进程 stdout 读取是 `await` 点，取消（`cancel`）在此期间可介入（设计如此）。
- 日志写入用各自文件句柄（执行 Task 独占），无需加锁。
- `context.json`（位于 `work/` 内）由执行 Task 在单环节内读写；API 只读 `state.json` 与 `context.json`（GET），不并发写 `context.json`。

---

## 10. 状态管理与持久化

### 10.1 数据模型（Pydantic v2）

```python
class StageState(BaseModel):
    id: str
    name: str
    status: Literal["pending","running","completed","failed","skipped","cancelled"] = "pending"
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: str | None = None

class ExecutionState(BaseModel):
    id: str
    workflow_id: str                       # workflow 文件夹名
    workflow_name: str                     # 展示名快照
    inputs: dict[str, str]
    stage_range: list[str] | None          # stage id 名单（连续子序列）；None=全部
    status: Literal["pending","running","completed","failed","cancelled"] = "pending"
    current_stage: str | None
    stages: list[StageState]
    work_dir: str
    exec_dir: str
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: str | None = None
    title: str | None = None           # 执行显示名：优先用户传入的 title，其次 workflow.execution_title 模板渲染结果；None 时客户端回退显示执行 id
```

### 10.2 持久化

- 每次状态变更即写 `executions/{id}/state.json`（原子写：临时文件 + `os.replace`）。
- 内存中 `ExecutionManager._executions` 为权威副本，磁盘为持久镜像。

---

## 11. 日志体系

> 目标：完善、规范、可排查。任何异常都带完整调用栈。

### 11.1 服务端日志

- `logging_config.py` 用 `logging.config.dictConfig` 统一配置。
- 两个 handler：
  - **控制台（stderr）**：`INFO+`，简洁格式。
  - **轮转文件** `~/.my_workflow/logs/server.log`：`DEBUG+`，`RotatingFileHandler`（10MB × 5），详细格式含异常栈与任务名。
- 格式：`%(asctime)s | %(levelname)-8s | %(taskName)s | %(name)s | %(funcName)s:%(lineno)d | %(message)s`
- 任务名：自定义 `logging.Filter` 从 `asyncio.current_task()` 取任务名（执行 Task 命名为 `exec-<id>`），无运行任务时记 `main`。
- 每个模块：`logger = logging.getLogger(__name__)`。
- 异常：统一用 `logger.exception("...")`（等价 `exc_info=True`），确保完整 traceback 入日志。

### 11.2 执行日志

- 每个执行：`executions/{id}/logs/execution.log`（合并）+ `logs/{stage_id}.log`（单环节）。
- 内容为子进程 stdout/stderr 实时流，逐行写入。
- 每个环节日志起始写分隔头：`===== [时间] Stage: <id> (<type>) =====` 与渲染后的执行命令。
- **agent 环节进度**：pi 以 `--mode json` 运行，逐行输出事件；服务端 `PiEventFormatter` 将事件转成精简人话实时写入日志，例如：
  ```
  🤖 agent started
  💭 thinking…
  🔧 read: extracted.txt
  🔧 bash: ls -la
    │ a.txt
    │ b.txt
  🔧 write: raw.md (123 lines)
  （流式）已读取 extracted.txt，整理为对话记录……写入 raw.md 完成。
  🤖 agent finished
  ```
  思考内容（thinking_delta）只留 marker 不入正文；助手文本（text_delta）按行流式；工具调用起止各一行（bash 输出缩进展示，错误标记 ⚠）。
- **心跳**：任何环节若超过 `HEARTBEAT_INTERVAL`（15s）无日志产出，写入一行 `… (elapsed 45s, still running)`，避免长静默环节（如慢脚本、慢 LLM 首 token）被误以为卡死。

### 11.3 异常与全局兜底

- 自定义异常层级（见 §12），各层捕获后 `logger.exception` 并转为合适的 HTTP 错误。
- FastAPI 注册全局异常处理：未捕获异常统一返回 500 并记录完整栈，不向客户端泄露内部细节（仅返回 request_id 便于对照日志）。
- 子进程失败：捕获 returncode 与 stdout 尾部，记入 stage 日志与 `StageExecutionError`。

---

## 12. 异常处理与错误模型

### 12.1 异常层级

```python
class MyWorkflowError(Exception): ...                 # 基类
class WorkflowNotFoundError(MyWorkflowError): ...     # 404
class WorkflowConfigError(MyWorkflowError): ...       # 422 配置非法
class ExecutionNotFoundError(MyWorkflowError): ...    # 404
class ExecutionStateError(MyWorkflowError): ...       # 409 状态非法（如对已完成执行 cancel）
class StageExecutionError(MyWorkflowError):           # 500 子进程失败
    stage_id: str; returncode: int; tail: str
class StageCancelled(MyWorkflowError): ...            # 取消
class ContextRenderError(MyWorkflowError): ...        # 422 模板渲染失败（缺失变量等）
```

### 12.2 HTTP 映射

| 异常 | 状态码 | body |
|---|---|---|
| `WorkflowNotFoundError` | 404 | `{error, message}` |
| `WorkflowConfigError` | 422 | `{error, message, detail}` |
| `ExecutionNotFoundError` | 404 | `{error, message}` |
| `ExecutionStateError` | 409 | `{error, message}` |
| `ContextRenderError` | 422 | `{error, message, stage_id}` |
| `StageExecutionError` | 500 | `{error, message, stage_id, returncode}` |
| 其它未捕获 | 500 | `{error:"internal", message, request_id}`（完整栈入日志） |

---

## 13. API 设计

> 所有路径前缀 `/api`。MVP 仅单执行；批量由客户端多次请求。

### 13.1 端点总览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/settings` | 读取生效中的用户设置（per-type 并发上限等，来自 `config.json`，只读） |
| GET | `/api/workflows` | 列出工作流（文件夹 id + 展示名 + stages 概览） |
| GET | `/api/workflows/{id}` | 工作流详情（含完整 stages） |
| POST | `/api/executions` | 创建并启动单个执行 |
| GET | `/api/executions` | 列出执行（`workflow_id` / `status` 过滤） |
| GET | `/api/executions/{id}` | 执行详情（完整 state） |
| GET | `/api/executions/{id}/context` | 读取当前 `context.json` |
| GET | `/api/executions/{id}/logs?stage=&tail=N` | 同步取日志末尾 N 行 |
| GET | `/api/executions/{id}/logs/stream[?stage=<id>]` | SSE 实时日志流；不带 `stage` 追踪合并日志，带 `stage` 追踪该环节日志（tail -f） |
| POST | `/api/executions/{id}/cancel` | 取消运行中的执行 |
| DELETE | `/api/executions/{id}` | 删除执行记录与工作目录 |
| GET | `/api/executions/{id}/files` | 列出 work/ 内文件（相对路径） |
| GET | `/api/executions/{id}/files?path=<rel>` | 读取某文件内容 |

### 13.2 关键请求/响应

**POST /api/executions**
```json
{
  "workflow": "subtitle_summary",                       // workflow 文件夹 id
  "inputs": {"subtitle_path": "/path/to/sub.json"},     // 自由 key-value
  "stage_range": ["extract_text", "raw_record", "summary"],  // 可选，stage id 名单（连续子序列）
  "title": "可选标签"                                    // 可选；未传时用 workflow.execution_title 模板渲染，仍无则回退执行 id
}
```
响应：`ExecutionState`（单条）。

**GET /api/workflows/{id}** 响应示例（详情，含 inputs 与完整 stages）：
```json
{
  "id": "subtitle_summary",
  "name": "字幕摘要",
  "description": "...",
  "inputs": [{"key": "subtitle_path", "description": "json/ass 字幕文件路径"}],
  "stages": [...]
}
```
`GET /api/workflows`（列表）返回 `workflows: [{id, name, description, version, stage_count, stage_ids}]`，不含 inputs / 完整 stages。

**SSE /api/executions/{id}/logs/stream[?stage=<id>]**
- `text/event-stream`，事件 `data:` 为日志行；从给定字节偏移轮询目标日志文件的新增字节。
- 不带 `stage` 追踪合并 `execution.log`，执行结束且读尽后发 `event: done`。
- 带 `stage` 追踪 `logs/{stage}.log`，该环节进入终态且读尽后发 `event: done`（客户端据此实时观看正在运行环节的日志，如 tail -f）。

---

## 14. 客户端设计

### 14.1 进程模型

- `main.js`：`app.whenReady()` -> 探测 `GET /api/health` -> 失败则 `spawn('uv', ['run','--project', serverDir, 'python','-m','app'], {cwd: serverDir, env:{...}})` -> 轮询最多 30s -> 创建窗口。
- 记录是否由本进程拉起服务端；`before-quit` 时回收（macOS `window-all-closed` 仅隐藏，保留服务端）。
- `preload.js`：`contextBridge` 暴露 `api.request(method,path,body)` 与 `api.serverStatus()`；渲染层不直接发 HTTP，统一走主进程代理（规避 CORS / mixed-content / EventSource 限制）。

### 14.2 UI 视图（React SPA，hash 路由）

| 视图 | 功能 |
|---|---|
| **Workflows** | 工作流列表/卡片 -> 详情（stages、说明）；「新建执行」入口 |
| **New Execution** | 选 workflow（显示 name，次显 id）；**通用 key-value 输入编辑器**：打开时按 workflow 的 `inputs` 预填 key（避免手写），仍可自由增删改；stage range 勾选（按 stage 名）；提交单个执行 |
| **Executions** | 列表：显示名（优先 `execution_title` 模板渲染结果，无则回退执行 id）、状态徽标、工作流、时间，可按状态/workflow 筛选 |
| **Execution Detail** | 阶段时间线 + 状态；实时日志（SSE 经主进程转发）；任意已开始环节均可点击查看其日志（正在运行环节走实时流 tail -f，已结束环节走历史日志）；`context.json` 查看；产物文件浏览 |

### 14.3 通用输入编辑器

- 客户端提供自由 key-value 编辑器：用户添加 `(key, value)` 行，无 schema 约束。
- **预填**：新建执行时按所选 workflow 的 `inputs`（默认输入键列表）自动装入 key 行（带默认 value 与 description 提示），避免用户手写常见键；用户仍可自由增删改。
- workflow 的 `description` 可补充提示起始环节所需输入，但不强制。

### 14.4 Phase 2 客户端能力（见 §17）

B站浏览/批量、定时监控、通知、单执行多输入表格——全部在客户端。

---

## 15. 配置

### 15.1 环境变量（路径/端口）

| 项 | 环境变量 | 默认值 |
|---|---|---|
| 监听地址 | `MY_WORKFLOW_HOST` | `127.0.0.1` |
| 端口 | `MY_WORKFLOW_PORT` | `8765` |
| 工作流目录 | `MY_WORKFLOW_WORKFLOWS_DIR` | `~/.my_workflow/workflows` |
| 执行目录 | `MY_WORKFLOW_EXECUTIONS_DIR` | `~/.my_workflow/executions` |
| 日志目录 | `MY_WORKFLOW_LOGS_DIR` | `~/.my_workflow/logs` |

- 无 `result_dir` 全局/工作流配置项。
- 阶段间不使用环境变量传递信息（统一走 `context.json`）；子进程仅继承 OS 默认环境（PATH 等）。
- 客户端拉起服务端时按需注入上述环境变量。

### 15.2 用户设置文件 `~/.my_workflow/config.json`

用户可编辑的**行为型**设置，JSON 格式，位于运行时根目录。区别于上表的环境变量（路径/端口，不可变快照）：`config.json` 是给用户调的行为参数，首启缺失时自动写入默认值以便发现与编辑。

当前仅有 per-type 并发上限一项（详见 §8.7 Layer 1）：

```json
{
  "concurrency": {
    "by_type": {
      "agent": 8,
      "script": null,
      "bash": null
    }
  }
}
```

- `concurrency.by_type.<type>`：该类型环节的**全局**跨工作流并发上限（正整数）；`null` 表示不限。
- 类型键仅 `agent` / `script` / `bash` 有效；未知键告警并忽略。非法值（0、负数、布尔、非整数）告警并忽略，保持该类型默认。
- 文件在服务端启动时读入一次并据此预创建信号量；修改后需**重启服务端**生效。文件缺失写默认值；损坏则告警并回退默认值（不阻止启动）。
- 可经 `GET /api/settings` 查询当前生效值（只读；编辑请改文件后重启）。

---

## 16. 示例工作流 subtitle_summary

> 仅作示例。输入只有 `subtitle_path`（json/ass，在 `workflow.yaml` 的 `inputs` 中声明以便前端预填），up_name/title 由脚本推导并写入 `context.json`，产物路径写死在脚本/prompt。`execution_title: "${{ subtitle_path | basename }}"` 使执行列表以字幕文件名作为显示名（如 `sub.json`）而非无意义的执行 id。

### 16.1 各环节

| 环节 | 类型 | 行为 |
|---|---|---|
| `extract_text.py` | script | 读 `context.json` -> `subtitle_path`；解析 json（B站 `body` 数组）/ ass（`Dialogue` 行，去样式标记）；输出 `work/extracted.txt`（每句一行）；推导 up_name/title（输入同名 `.meta.json` -> 字幕内元数据 -> 文件名兜底）；**更新 `context.json`**（原子写，追加顶层键 `up_name`、`title`、`paths`，基目录 `~/video_summaries`） |
| `raw_record.agent.md` | agent | 读 `work/extracted.txt`；prompt 经 `${{ title }}`/`${{ up_name }}`/`${{ paths.raw }}` 注入元数据与输出路径；整理为对话段落、纠错别字，**不改内容**；写入 `${{ paths.raw }}` |
| `summary.agent.md` | agent | 读 `${{ paths.raw }}`；结构化重构、完整保留信息；写入 `${{ paths.summary }}` |
| `abstract.agent.md` | agent | 读 `${{ paths.summary }}`；200–400 字精炼摘要；写入 `${{ paths.abstract }}` |

### 16.2 context.json 经 extract_text 更新后（节选）

```json
{
  "execution_id": "subtitle_summary_20260802_153000_a1b2c3",
  "workflow_id": "subtitle_summary",
  "subtitle_path": "/path/to/sub.json",
  "up_name": "某UP主",
  "title": "视频标题",
  "paths": {
    "raw": "~/video_summaries/raw/某UP主/视频标题.md",
    "summary": "~/video_summaries/summary/某UP主/视频标题.md",
    "abstract": "~/video_summaries/abstract/某UP主/视频标题.md"
  }
}
```

### 16.3 raw_record.agent.md 示例（含变量替换）

```markdown
# 任务：生成原始对话记录
视频标题：${{ title }}
UP主：${{ up_name }}

你正在工作流中执行，当前目录即工作目录。请读取 extracted.txt（从字幕提取的纯文本，每句一行）。
将其整理为连贯的对话记录：
- 只整理格式、保证语言连贯、纠正明显错别字
- 不对内容做任何摘要或修改
- 采用对话式段落

将结果写入：${{ paths.raw }}
文件开头用一级标题写视频标题，之后是对话内容。
完成后用一句话确认。
```

### 16.4 关键约定

- 基目录 `~/video_summaries` 写死在 `extract_text.py` 与各 agent prompt 中，**不**作为工作流/服务端配置项。
- agent 的 cwd 是 `work/`，故读取 `extracted.txt` 用相对路径；输出路径由 `${{ paths.* }}` 替换为绝对路径。
- 输入仅 `subtitle_path`，支持 `.json` 与 `.ass`。
- `context.json`（位于 `work/`）由 `extract_text.py`（脚本）更新；agent 仅读取/引用，不修改，避免 LLM 破坏共享字典。

---

## 17. Phase 2 扩展（全部客户端侧）

> 服务端不增加任何业务逻辑；Phase 2 能力均由客户端实现，复用 Phase 1 的通用 API。

### 17.1 B站集成

- 客户端新增「B站投稿」视图：列出指定 UP 主投稿，批量勾选。
- 下载字幕在客户端完成（调用第三方下载能力/脚本）。
- 对每个字幕文件，客户端调用 `POST /api/executions`（workflow=subtitle_summary, inputs={subtitle_path:...}）创建执行。
- 即**批量执行 = 客户端循环单次请求**，服务端无需批量接口。

### 17.2 定时监控

- 客户端定时器（如每小时）扫描预定义 UP 主投稿，发现新视频则下载字幕并建执行。
- 完成后发 macOS 通知（`node-notifier` 或 `terminal-notifier`）。

### 17.3 单执行多输入（表格，未来）

- 一次创建一个执行但带多组输入（表格录入），后续按需实现；MVP 不做。

### 17.4 知识管理

- summary/abstract 已结构化落盘，便于后续在客户端做检索/二次提炼（Phase 2+）。

---

## 18. 工程实践与可维护性

- **类型标注**：全量标注，目标 mypy/pyright strict。
- **Lint/Format**：ruff（替代 black+isort+flake8）。
- **asyncio 模型规范**：执行引擎基于 asyncio 单事件循环，每执行一 `Task`；同步代码段无需锁；小文件 I/O（`state.json`/`context.json`）保持同步（本地单用户、文件极小，阻塞可忽略）；禁止在事件循环中长阻塞（SSE 用 `async` generator + `asyncio.sleep`）。
- **原子写**：`state.json`、`context.json` 先写临时文件再 `os.replace`。
- **路径**：一律 `pathlib.Path`，禁止字符串拼接路径。
- **分发**：`match stage.type` 扩展环节类型。
- **模板渲染**：Jinja2 + `StrictUndefined` + `quote` 过滤器；渲染失败即 `ContextRenderError`，不静默。
- **测试**：`pytest`；对 workflow 加载、stage_range 连续性校验、状态机、取消、模板渲染做单测；用 fake subprocess 验证执行引擎。

---

## 19. 安全考量

- 仅监听 `127.0.0.1`，不暴露外网。
- 文件读取 API 限制在 `executions/{id}/` 内，校验 path 不越界（防 `..` 穿越）。
- 客户端渲染层不直接执行服务端返回内容为 HTML（防 XSS）。
- 执行的脚本/agent 拥有当前用户权限（本地工具，按需信任工作流作者）。
- 模板替换为纯文本插入（非代码求值），`run` 命令经 shell 执行需用户自行用 `quote` 过滤器处理不可信路径。

---

## 20. Phase 1（MVP）范围与验收标准

### 范围

- 服务端：workflow 发现/加载、单执行引擎（asyncio）、stage_range（名单+连续校验）、`context.json` 共享字典 + Jinja2 替换、状态持久化与恢复、日志体系、SSE、文件浏览、取消/删除。
- 客户端：拉起服务端、Workflows / New Execution / Executions / Execution Detail 四视图、通用输入编辑器、stage 名勾选、实时日志、`context.json` 查看、产物浏览。
- 示例工作流 `subtitle_summary` 端到端跑通。
- launchagent 安装脚本。

### 验收

- [ ] `uv run python -m app` 独立启动，`/api/health` 返回 200。
- [ ] 运行安装脚本将示例工作流从 `samples/workflows/` 拷贝到 `~/.my_workflow/workflows/`。
- [ ] 客户端启动自动拉起服务端并展示工作流列表。
- [ ] 客户端能新建单个执行、按 stage 名选 range、填自由输入。
- [ ] `execution_id` 形如 `<workflow_id>_<YYYYMMDD_HHMMSS>_<随机>`；`context.json` 位于 `work/` 内，环节可直接读写。
- [ ] `script` / `bash` / `agent` 三种阶段类型均可执行；阶段成败以子进程返回码为准，失败时客户端可查看该阶段日志。
- [ ] 执行中实时日志（SSE）与阶段状态正确流转；异常带完整栈入服务端日志（含任务名）。
- [ ] `context.json` 随环节推进被脚本更新；下游 prompt 的 `${{ }}` 替换正确；缺失变量报错而非静默。
- [ ] 取消执行能终止子进程并置 cancelled。
- [ ] 服务端重启后，中断的执行被标记为 failed。
- [ ] `subtitle_summary` 端到端产出 `~/video_summaries/{raw,summary,abstract}/<up>/<title>.md`。
- [ ] launchagent 脚本可安装/卸载。

---

*文档版本：1.4 · 最后更新：2026-08-02*
*变更（1.4）：workflow 明确区分 id（文件夹名，标识符）与 name（展示名）；客户端显示优先 name、次显 id。workflow.yaml 新增可选 `inputs`（默认输入键列表），前端新建执行时据此预填 key，避免用户手写；输入仍为自由 key-value，不校验。*
*变更（1.3）：服务端由 Flask+waitress（同步线程）重构为 FastAPI+uvicorn（asyncio 单事件循环）：每执行一个 asyncio.Task，子进程改用 create_subprocess_exec 异步流式读取；SSE 改为 async generator + StreamingResponse；状态读写单线程无需锁；日志以任务名替代线程名；取消改为以进程组（start_new_session + killpg）发信号，确保 bash/pi 派生的子进程一并终止。*
*变更（1.2）：示例工作流移至顶层 samples/workflows，由安装脚本拷贝；context.json 移入 work/；客户端保存工作流原地写回不做版本快照；workflow 文件夹名=唯一 id；execution_id=workflow_id+时间+随机；阶段成败以返回码为准（失败可查阶段日志）；新增 bash 阶段类型；pi_agent 改名 agent（engine 可选默认 pi）。*
*变更（1.1）：stage_range 改为 stage id 名单；阶段状态机调整；改用 context.json + Jinja2 变量替换（去环境变量）。*
