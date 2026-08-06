"""HTTP API routes + global error handlers (FastAPI / asyncio).

All routes are prefixed with ``/api``. Error handlers translate domain
exceptions into JSON and log full tracebacks (never leaking internals to the
client beyond a request_id). Route handlers are ``async def``; long-running
work (subprocess execution, SSE streaming) is genuinely async, while small
file I/O (state.json / context.json) stays synchronous -- acceptable for a
local single-user server with tiny files.
"""

from __future__ import annotations

import logging
import secrets
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from ..errors import MyWorkflowError, ValidationError
from ..models import Workflow, WorkflowInput, WorkflowStage

logger = logging.getLogger(__name__)


def register_routes(app: FastAPI) -> None:
    @app.middleware("http")
    async def _set_request_id(request: Request, call_next):
        request_id = secrets.token_hex(8)
        request.state.request_id = request_id
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        return response

    # ------------------------------------------------------------------
    # health
    # ------------------------------------------------------------------
    @app.get("/api/health")
    async def health(request: Request):
        return {"status": "ok", "request_id": request.state.request_id}

    # ------------------------------------------------------------------
    # settings (user-editable runtime config from ~/.my_workflow/config.json)
    # ------------------------------------------------------------------
    @app.get("/api/settings")
    async def get_settings(request: Request):
        """Return the effective user settings (concurrency caps by stage type,
        etc.) loaded at startup."""
        settings = request.app.state.settings
        return settings.model_dump(mode="json")

    @app.put("/api/settings")
    async def update_settings(request: Request):
        """Live-update the per-stage-type concurrency caps.

        Body shape mirrors GET: ``{"concurrency": {"by_type": {<type>: int|null}}}}``.
        Validates the map, persists it to config.json, and recreates the
        per-type semaphores in place so the new caps take effect immediately
        (no server restart). Unknown type keys / invalid values are ignored
        with a warning (consistent with ``UserSettings.load``).
        """
        settings = request.app.state.settings
        exec_mgr = request.app.state.execution_manager
        try:
            body = await request.json()
        except Exception:
            body = {}
        if not isinstance(body, dict):
            raise ValidationError("request body must be a JSON object")
        conc = body.get("concurrency")
        if not isinstance(conc, dict):
            raise ValidationError("field 'concurrency' must be an object")
        by_type = conc.get("by_type")
        if not isinstance(by_type, dict):
            raise ValidationError("field 'concurrency.by_type' must be an object")
        config = request.app.state.config
        resolved = settings.update_concurrency(by_type, config.settings_path)
        exec_mgr.apply_type_concurrency(resolved)
        logger.info("Updated concurrency.by_type=%s", resolved)
        return settings.model_dump(mode="json")

    # ------------------------------------------------------------------
    # workflows
    # ------------------------------------------------------------------
    @app.get("/api/workflows")
    async def list_workflows(request: Request):
        wf_mgr = request.app.state.workflow_manager
        workflows = wf_mgr.list_workflows()
        return {"workflows": [_wf_summary(w) for w in workflows]}

    @app.get("/api/workflows/{wf_id}")
    async def get_workflow(wf_id: str, request: Request):
        wf_mgr = request.app.state.workflow_manager
        wf = wf_mgr.load(wf_id)
        return _wf_detail(wf, wf_mgr.workflow_dir(wf_id))

    @app.put("/api/workflows/{wf_id}")
    async def update_workflow(wf_id: str, request: Request):
        """Update a workflow's workflow.yaml in place (preserving comments).

        Accepts a full workflow config dict; the folder name stays the
        authoritative id. Stage add / remove is not supported here (it would
        imply creating / deleting script or prompt files) -- edit the yaml in
        an external editor for that.
        """
        wf_mgr = request.app.state.workflow_manager
        try:
            body = await request.json()
        except Exception:
            body = {}
        if not isinstance(body, dict):
            raise ValidationError("request body must be a JSON object")
        if not isinstance(body.get("stages"), list):
            raise ValidationError("field 'stages' must be a list")
        inputs = body.get("inputs")
        if inputs is not None and (
            not isinstance(inputs, list) or not all(isinstance(i, dict) for i in inputs)
        ):
            raise ValidationError("field 'inputs' must be a list of objects")
        wf = wf_mgr.save(wf_id, body)
        return _wf_detail(wf, wf_mgr.workflow_dir(wf_id))

    # ------------------------------------------------------------------
    # executions
    # ------------------------------------------------------------------
    @app.post("/api/executions")
    async def create_execution(request: Request):
        exec_mgr = request.app.state.execution_manager
        try:
            body = await request.json()
        except Exception:
            body = {}
        if not isinstance(body, dict):
            body = {}
        workflow_id = body.get("workflow")
        if not workflow_id or not isinstance(workflow_id, str):
            raise ValidationError("field 'workflow' is required (string)")
        inputs = body.get("inputs", {})
        if not isinstance(inputs, dict) or not all(
            isinstance(k, str) and isinstance(v, str) for k, v in inputs.items()
        ):
            raise ValidationError("field 'inputs' must be dict[str, str]")
        stage_range = body.get("stage_range")
        if stage_range is not None and (
            not isinstance(stage_range, list) or not all(isinstance(x, str) for x in stage_range)
        ):
            raise ValidationError("field 'stage_range' must be list[str]")
        title = body.get("title")
        if title is not None and not isinstance(title, str):
            raise ValidationError("field 'title' must be a string")

        state = exec_mgr.create_execution(workflow_id, inputs, stage_range, title)
        return JSONResponse(status_code=201, content=state.model_dump(mode="json"))

    @app.get("/api/executions")
    async def list_executions(
        request: Request, workflow_id: str | None = None, status: str | None = None
    ):
        exec_mgr = request.app.state.execution_manager
        states = exec_mgr.list_executions(workflow_id=workflow_id, status=status)
        return {"executions": [s.model_dump(mode="json") for s in states]}

    @app.get("/api/executions/{exec_id}")
    async def get_execution(exec_id: str, request: Request):
        exec_mgr = request.app.state.execution_manager
        state = exec_mgr.get(exec_id)
        return state.model_dump(mode="json")

    @app.get("/api/executions/{exec_id}/context")
    async def get_context(exec_id: str, request: Request):
        exec_mgr = request.app.state.execution_manager
        ctx = exec_mgr.get_context(exec_id)
        return ctx

    @app.get("/api/executions/{exec_id}/logs")
    async def get_logs(
        exec_id: str,
        request: Request,
        stage: str | None = None,
        tail: int | None = None,
    ):
        exec_mgr = request.app.state.execution_manager
        state = exec_mgr.get(exec_id)
        logs_dir = Path(state.exec_dir) / "logs"
        log_file = logs_dir / f"{stage}.log" if stage else logs_dir / "execution.log"
        if not log_file.exists():
            return {"content": "", "exists": False, "size": 0}
        # 读取整个文件字节，size 与读取原子一致，作为客户端 SSE 订阅起点
        # (offset)，避免历史与增量重复或丢失。
        raw = log_file.read_bytes()
        size = len(raw)
        lines = raw.decode("utf-8", errors="replace").splitlines()
        if tail is not None and tail >= 0:
            lines = lines[-tail:]
        return {"content": "\n".join(lines), "exists": True, "size": size}

    @app.get("/api/executions/{exec_id}/logs.json")
    async def get_logs_json(exec_id: str, request: Request):
        """Per-stage command/prompt log (logs.json)."""
        exec_mgr = request.app.state.execution_manager
        logs = exec_mgr.get_logs_json(exec_id)
        if logs is None:
            return {"exists": False}
        dump = logs.model_dump(mode="json")
        dump["exists"] = True
        return dump

    @app.get("/api/executions/{exec_id}/logs/stream")
    async def stream_logs(
        exec_id: str,
        request: Request,
        stage: str | None = None,
        offset: int | None = None,
    ):
        streamer = request.app.state.log_streamer
        # validate existence (raises 404 if missing)
        exec_mgr = request.app.state.execution_manager
        exec_mgr.get(exec_id)
        # 从指定字节偏移开始 tail，与历史拉取对齐，避免重复发历史。
        start = max(0, offset) if offset is not None else 0
        return StreamingResponse(
            streamer.stream(exec_id, stage, start),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    @app.post("/api/executions/{exec_id}/cancel")
    async def cancel_execution(exec_id: str, request: Request):
        exec_mgr = request.app.state.execution_manager
        state = await exec_mgr.cancel(exec_id)
        return state.model_dump(mode="json")

    @app.post("/api/executions/{exec_id}/resume")
    async def resume_execution(exec_id: str, request: Request):
        """Continue a finished execution **in place** from a stage: re-run it
        (and the stages after it) in the same folder, reusing the work_dir so
        earlier stages' context/outputs survive. No new execution is created."""
        exec_mgr = request.app.state.execution_manager
        try:
            body = await request.json()
        except Exception:
            body = {}
        if not isinstance(body, dict):
            body = {}
        from_stage = body.get("from_stage")
        if not from_stage or not isinstance(from_stage, str):
            raise ValidationError("field 'from_stage' is required (string)")
        title = body.get("title")
        if title is not None and not isinstance(title, str):
            raise ValidationError("field 'title' must be a string")
        state = exec_mgr.resume_execution(exec_id, from_stage, title)
        return JSONResponse(status_code=200, content=state.model_dump(mode="json"))

    @app.delete("/api/executions/{exec_id}")
    async def delete_execution(exec_id: str, request: Request):
        exec_mgr = request.app.state.execution_manager
        await exec_mgr.delete(exec_id)
        return {"deleted": exec_id}

    # ------------------------------------------------------------------
    # files (work/ browsing)
    # ------------------------------------------------------------------
    @app.get("/api/executions/{exec_id}/files")
    async def list_or_read_files(exec_id: str, request: Request, path: str | None = None):
        exec_mgr = request.app.state.execution_manager
        state = exec_mgr.get(exec_id)
        work_dir = Path(state.work_dir)
        if path is None:
            files = _list_files(work_dir)
            return {"files": files}
        # read a specific file
        target = _safe_join(work_dir, path)
        if target is None or not target.is_file():
            return JSONResponse(
                status_code=404,
                content={"error": "not_found", "message": f"file not found: {path}"},
            )
        try:
            content = target.read_text(encoding="utf-8", errors="replace")
        except Exception as e:
            return JSONResponse(
                status_code=500,
                content={"error": "read_error", "message": str(e)},
            )
        return {"path": path, "content": content}

    # ------------------------------------------------------------------
    # error handlers
    # ------------------------------------------------------------------
    @app.exception_handler(MyWorkflowError)
    async def _handle_domain_error(request: Request, exc: MyWorkflowError):
        logger.warning("Domain error: %s", exc, exc_info=True)
        return JSONResponse(status_code=exc.status_code, content=exc.to_dict())

    @app.exception_handler(StarletteHTTPException)
    async def _handle_http_error(request: Request, exc: StarletteHTTPException):
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": "not_found", "message": str(exc.detail)},
        )

    @app.exception_handler(Exception)
    async def _handle_unexpected(request: Request, exc: Exception):
        request_id = getattr(request.state, "request_id", None)
        logger.exception("Unhandled exception (request_id=%s)", request_id)
        return JSONResponse(
            status_code=500,
            content={
                "error": "internal",
                "message": "internal server error",
                "request_id": request_id,
            },
        )


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _wf_summary(wf: Workflow) -> dict:
    return {
        "id": wf.id,
        "name": wf.name,
        "description": wf.description,
        "version": wf.version,
        "stage_count": len(wf.stages),
        "stage_ids": wf.stage_ids,
    }


def _wf_detail(wf: Workflow, wf_dir: Path) -> dict:
    return {
        "id": wf.id,
        "name": wf.name,
        "description": wf.description,
        "version": wf.version,
        "execution_title": wf.execution_title,
        "dir": str(wf_dir),
        "inputs": [_input_summary(i) for i in wf.inputs],
        "stages": [_stage_summary(s) for s in wf.stages],
    }


def _input_summary(i: WorkflowInput) -> dict:
    d = {"key": i.key}
    if i.value is not None:
        d["value"] = i.value
    if i.description:
        d["description"] = i.description
    return d


def _stage_summary(s: WorkflowStage) -> dict:
    d = {"id": s.id, "name": s.name, "type": s.type, "description": s.description}
    if s.type == "script":
        d["script"] = s.script
    elif s.type == "bash":
        d["run"] = s.run
    elif s.type == "agent":
        d["prompt"] = s.prompt
        d["engine"] = s.engine or "pi"
        if s.model:
            d["model"] = s.model
        if s.thinking:
            d["thinking"] = s.thinking
    if s.concurrency is not None:
        d["concurrency"] = s.concurrency
    return d


def _list_files(root: Path) -> list[str]:
    """List all files under ``root`` as relative posix paths."""
    result: list[str] = []
    for p in sorted(root.rglob("*")):
        if p.is_file():
            result.append(p.relative_to(root).as_posix())
    return result


def _safe_join(base: Path, rel: str) -> Path | None:
    """Join ``rel`` onto ``base`` rejecting path traversal."""
    if not rel:
        return None
    rel_path = Path(rel)
    if rel_path.is_absolute():
        return None
    target = (base / rel_path).resolve()
    try:
        target.relative_to(base.resolve())
    except ValueError:
        return None
    return target
