"""Asynchronous execution engine.

Each execution runs as its own ``asyncio.Task``; stages run sequentially within
that task (``await``ed). State is the authority in ``_executions`` and mirrored
atomically to ``state.json`` on every change.

Concurrency model (asyncio, single event loop, single thread):
- ``_executions`` authoritative state dict -- no lock needed: synchronous code
  segments (without ``await``) are atomic on a single-threaded loop.
- ``_tasks`` execution task handles
- ``_procs``  current subprocess per execution (for cancel)
- ``_cancel_flags`` cancel markers
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import secrets
import shlex
import shutil
import signal
import time
from datetime import datetime
from pathlib import Path

from .config import Config
from .context import ContextManager
from .errors import (
    ExecutionNotFoundError,
    ExecutionStateError,
    StageCancelled,
    StageExecutionError,
)
from .models import ExecutionLogs, ExecutionState, StageState, Workflow, WorkflowStage
from .pi_events import PiEventFormatter
from .settings import UserSettings
from .workflow_manager import WorkflowManager

logger = logging.getLogger(__name__)

# When a stage produces no log output for this long, emit a heartbeat line so
# the live log never looks frozen ("is it stuck?" anxiety). With pi --mode json
# the agent streams events constantly, so this mainly covers silent script/bash
# stages and slow pre-first-token gaps.
HEARTBEAT_INTERVAL = 15


class ExecutionManager:
    def __init__(
        self, config: Config, workflow_manager: WorkflowManager, settings: UserSettings
    ) -> None:
        self.config = config
        self.wf_manager = workflow_manager
        self.settings = settings
        self._executions: dict[str, ExecutionState] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._procs: dict[str, asyncio.subprocess.Process | None] = {}
        self._cancel_flags: set[str] = set()
        # Per-stage concurrency semaphores, keyed by (workflow_id, stage_id) and
        # shared across all executions of that workflow. Lazily created on first
        # use; see _stage_semaphore. Workflow/stage counts are small and stable,
        # so these are never evicted.
        self._semaphores: dict[tuple[str, str], asyncio.Semaphore] = {}
        # Per-stage-type concurrency semaphores, shared across ALL workflows /
        # executions. Created eagerly at startup from the loaded user settings
        # (config.json): at most N stages of a given type may run at once, the
        # outer guard protecting shared downstream resources (e.g. agent LLM
        # endpoints) regardless of which workflow produced the request. Types
        # with no cap (None) get no semaphore. The whole dict is recreated
        # live by :meth:`apply_type_concurrency` when the user edits the caps
        # via PUT /api/settings (no server restart needed).
        self._type_semaphores: dict[str, asyncio.Semaphore] = {}
        for type_, limit in settings.concurrency.by_type.items():
            if isinstance(limit, int) and limit >= 1:
                self._type_semaphores[type_] = asyncio.Semaphore(limit)

    # ------------------------------------------------------------------
    # lifecycle: startup recovery
    # ------------------------------------------------------------------

    def recover(self) -> None:
        """Load persisted executions from disk; mark interrupted ones failed.

        Runs at startup (before the event loop starts), so it is synchronous:
        plain file reads, no awaits, no task scheduling.
        """
        if not self.config.executions_dir.exists():
            return
        for entry in sorted(self.config.executions_dir.iterdir()):
            if not entry.is_dir():
                continue
            state_path = entry / "state.json"
            if not state_path.exists():
                continue
            try:
                state = ExecutionState.model_validate_json(state_path.read_text("utf-8"))
            except Exception:
                logger.exception("Failed to load state.json at %s", state_path)
                continue
            if state.status in ("running", "pending"):
                state.status = "failed"
                state.error = "Interrupted (server restart)"
                state.finished_at = datetime.now()
                for st in state.stages:
                    if st.status in ("pending", "running"):
                        st.status = "failed"
                        st.error = "Interrupted (server restart)"
                        st.finished_at = datetime.now()
                self._write_state(state)
            self._executions[state.id] = state
            logger.info("Recovered execution %s (status=%s)", state.id, state.status)

    # ------------------------------------------------------------------
    # create + start
    # ------------------------------------------------------------------

    def create_execution(
        self,
        workflow_id: str,
        inputs: dict[str, str],
        stage_range: list[str] | None,
        title: str | None,
    ) -> ExecutionState:
        """Create a new execution, persist it, and start it as an asyncio task.

        Called from an async route handler, so the event loop is running and
        ``asyncio.create_task`` is safe. All setup here is synchronous (small
        file writes); only the execution itself runs concurrently as a task.
        """
        wf = self.wf_manager.load(workflow_id)
        self._validate_stage_range(wf, stage_range)

        exec_id = self._gen_exec_id(workflow_id)
        exec_dir = self.config.executions_dir / exec_id
        work_dir = exec_dir / "work"
        logs_dir = exec_dir / "logs"
        work_dir.mkdir(parents=True, exist_ok=True)
        logs_dir.mkdir(parents=True, exist_ok=True)

        now = datetime.now()

        # initial context.json (in work/) -- written before the title template
        # is rendered so the template sees exactly what stages see (inputs +
        # execution metadata).
        ctx = ContextManager(work_dir)
        initial: dict[str, object] = {
            "execution_id": exec_id,
            "workflow_id": workflow_id,
            "workflow_name": wf.name,
            "work_dir": str(work_dir),
            "exec_dir": str(exec_dir),
            "created_at": now.isoformat(timespec="seconds"),
            **inputs,
        }
        ctx.write(initial)

        # Display name (state.title) priority:
        #   1. explicit user-provided title (request body)
        #   2. workflow's `execution_title` Jinja template rendered against the
        #      context (e.g. '${{ subtitle_path | basename }}')
        #   3. None -> the client falls back to showing the execution id
        # Template rendering is best-effort: a missing variable or syntax
        # error falls back to None (-> id) rather than failing the whole
        # execution creation.
        resolved_title = title
        if resolved_title is None and wf.execution_title:
            resolved_title = self._render_execution_title(ctx, wf.execution_title)

        state = ExecutionState(
            id=exec_id,
            workflow_id=workflow_id,
            workflow_name=wf.name,
            inputs=inputs,
            stage_range=stage_range,
            stages=[StageState(id=st.id, name=st.name or st.id) for st in wf.stages],
            work_dir=str(work_dir),
            exec_dir=str(exec_dir),
            created_at=now,
            title=resolved_title,
        )

        self._write_state(state)
        self._executions[exec_id] = state

        # start the execution task
        task = asyncio.create_task(
            self._run_execution(exec_id, wf, state),
            name=f"exec-{exec_id}",
        )
        self._tasks[exec_id] = task
        return state

    def resume_execution(
        self,
        src_exec_id: str,
        from_stage: str,
        title: str | None,
    ) -> ExecutionState:
        """Continue a finished execution **in place** from ``from_stage``.

        No new execution/folder is created: the original ``exec_id`` / ``exec_dir``
        / ``work_dir`` are reused. Stages before ``from_stage`` keep their
        completed status (and their context / outputs in ``work_dir`` survive),
        so a failed/cancelled run can be retried from the offending stage without
        redoing completed work. Stages from ``from_stage`` onward are reset to
        ``pending`` and re-run; their per-stage log files are truncated so each
        shows only its latest attempt (the merged ``execution.log`` keeps the
        full timeline).

        ``context.json`` is intentionally NOT rewritten so earlier stages'
        context survives.
        """
        state = self.get(src_exec_id)
        if state.status in ("running", "pending"):
            raise ExecutionStateError(
                f"Cannot resume execution in status {state.status!r}; "
                "wait for it to finish or cancel it first"
            )
        wf = self.wf_manager.load(state.workflow_id)
        if from_stage not in wf.stage_ids:
            raise ExecutionStateError(
                f"stage {from_stage!r} not found in workflow {wf.id!r}"
            )

        base_range = state.stage_range if state.stage_range is not None else wf.stage_ids
        if from_stage not in base_range:
            raise ExecutionStateError(
                f"stage {from_stage!r} was not part of execution "
                f"{src_exec_id!r}'s range"
            )
        from_idx = base_range.index(from_stage)
        resume_ids = set(base_range[from_idx:])

        # Reset the to-be-rerun stages back to pending (clear errors + timestamps).
        # Earlier completed stages are left untouched so their results survive.
        for st in state.stages:
            if st.id in resume_ids:
                st.status = "pending"  # type: ignore[assignment]
                st.started_at = None
                st.finished_at = None
                st.error = None

        # Reset the execution-level outcome so _run_execution runs again. Keep
        # started_at (first start) for an honest timeline; _run_execution only
        # sets it when None.
        state.status = "pending"  # type: ignore[assignment]
        state.current_stage = None
        state.finished_at = None
        state.error = None
        if title is not None:
            state.title = title

        # Truncate per-stage logs for the rerun stages so each shows only its
        # latest attempt (the merged execution.log still appends the full
        # timeline). The previous run's task already closed these handles.
        logs_dir = Path(state.exec_dir) / "logs"
        for st in state.stages:
            if st.id in resume_ids:
                stage_log = logs_dir / f"{st.id}.log"
                if stage_log.exists():
                    stage_log.write_bytes(b"")

        self._write_state(state)

        task = asyncio.create_task(
            self._run_execution(src_exec_id, wf, state),
            name=f"exec-{src_exec_id}",
        )
        self._tasks[src_exec_id] = task
        return state

    # ------------------------------------------------------------------
    # queries
    # ------------------------------------------------------------------

    def list_executions(
        self, workflow_id: str | None = None, status: str | None = None
    ) -> list[ExecutionState]:
        items = list(self._executions.values())
        items.sort(key=lambda s: s.created_at, reverse=True)
        if workflow_id:
            items = [s for s in items if s.workflow_id == workflow_id]
        if status:
            items = [s for s in items if s.status == status]
        return items

    def get(self, exec_id: str) -> ExecutionState:
        state = self._executions.get(exec_id)
        if state is None:
            raise ExecutionNotFoundError(exec_id)
        return state

    def get_context(self, exec_id: str) -> dict[str, object]:
        state = self.get(exec_id)
        return ContextManager(Path(state.work_dir)).read()

    def get_logs_json(self, exec_id: str) -> ExecutionLogs | None:
        """Return the parsed per-stage command log (logs.json), or None if absent."""
        state = self.get(exec_id)
        path = Path(state.exec_dir) / "logs.json"
        if not path.exists():
            return None
        try:
            return ExecutionLogs.model_validate_json(path.read_text("utf-8"))
        except Exception:
            logger.exception("Failed to parse logs.json at %s", path)
            return None

    # ------------------------------------------------------------------
    # cancel / delete
    # ------------------------------------------------------------------

    async def cancel(self, exec_id: str) -> ExecutionState:
        state = self.get(exec_id)
        if state.status not in ("pending", "running"):
            raise ExecutionStateError(f"Cannot cancel execution in status {state.status!r}")
        self._cancel_flags.add(exec_id)
        proc = self._procs.get(exec_id)
        if proc is not None and proc.returncode is None and proc.pid is not None:
            logger.info("Cancelling execution %s, terminating subprocess", exec_id)
            # Kill the whole process group (see start_new_session in _run_stage)
            # so children spawned by bash/pi die too, not just the shell.
            self._kill_proc_group(proc, signal.SIGTERM)
            try:
                await asyncio.wait_for(proc.wait(), timeout=3)
            except TimeoutError:
                logger.warning("Subprocess did not terminate, killing")
                self._kill_proc_group(proc, signal.SIGKILL)
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(proc.wait(), timeout=3)
        return self.get(exec_id)

    async def delete(self, exec_id: str) -> None:
        state = self.get(exec_id)
        if state.status in ("running", "pending"):
            raise ExecutionStateError("Cannot delete a running execution; cancel it first")
        exec_dir = Path(state.exec_dir).resolve()
        self._executions.pop(exec_id, None)
        self._tasks.pop(exec_id, None)
        self._procs.pop(exec_id, None)
        self._cancel_flags.discard(exec_id)
        # work_dir always lives inside exec_dir (resume now runs in place, so no
        # execution borrows another's work_dir); removing exec_dir cleans up
        # everything. Legacy forked executions whose work_dir lived elsewhere
        # simply leave that borrowed work_dir for its owner to clean up.
        await asyncio.to_thread(self._remove_dir, exec_dir)
        logger.info("Deleted execution %s", exec_id)

    @staticmethod
    def _remove_dir(path: Path) -> None:
        if path.exists():
            shutil.rmtree(path)

    # ------------------------------------------------------------------
    # execution task
    # ------------------------------------------------------------------

    async def _run_execution(self, exec_id: str, wf: Workflow, state: ExecutionState) -> None:
        logger.info("Execution %s starting (workflow=%s)", exec_id, wf.id)
        state.status = "running"
        # Preserve the original start time on an in-place resume; only set it on
        # the first run.
        if state.started_at is None:
            state.started_at = datetime.now()
        self._write_state(state)

        log_writer = _LogWriter(Path(state.exec_dir) / "logs")
        logs_json = _LogsJson(Path(state.exec_dir) / "logs.json", state)
        # Final outcome: "completed" | "cancelled" | "failed"
        outcome: str = "completed"
        outcome_error: str | None = None
        # Record every stage (including skipped) so logs.json matches the
        # workflow's full stage list even when only a range runs.
        for stage in wf.stages:
            logs_json.record_skipped(stage.id, stage.name or stage.id, stage.type)
        try:
            for stage in wf.stages:
                if not self._in_range(stage.id, state.stage_range):
                    self._set_stage_status(state, stage.id, "skipped")
                    logs_json.record_end(stage.id, "skipped")
                    continue
                # Skip stages already completed (e.g. when resuming in place
                # from a later stage): their context/outputs are preserved and
                # there is nothing to redo. logs.json keeps their prior entry.
                cur = self._find_stage(state, stage.id)
                if cur is not None and cur.status == "completed":
                    continue
                # cancellation detected between stages
                if exec_id in self._cancel_flags:
                    self._set_stage_status(state, stage.id, "cancelled")
                    logs_json.record_end(stage.id, "cancelled")
                    outcome = "cancelled"
                    break

                # Two layered concurrency caps, both acquired *before* the
                # stage is marked running (so while queued it stays "pending"
                # and the UI reflects that it has not actually started):
                #
                #   1. per-stage (workflow.yaml `concurrency`) -- keyed by
                #      (workflow_id, stage_id), a finer-grained cap for one
                #      specific stage.
                #   2. per-type (config.json `concurrency.by_type`) -- keyed by
                #      stage.type, the global outer guard across ALL workflows
                #      (e.g. agent=8 protects rate-limited LLM endpoints).
                #
                # The per-stage (more specific) semaphore is acquired first so
                # stages queued behind their local cap do NOT hold a global
                # per-type slot that sibling stages of the same type (from
                # other workflows) could otherwise use. Release is the reverse.
                # Stages without a given cap skip that acquire/release entirely.
                sem_stage = self._stage_semaphore(wf.id, stage)
                sem_type = self._type_semaphore(stage.type)
                acquired_stage = False
                acquired_type = False
                try:
                    if sem_stage is not None:
                        await sem_stage.acquire()
                        acquired_stage = True
                    # cancellation detected while queued for the per-stage semaphore
                    if exec_id in self._cancel_flags:
                        self._set_stage_status(state, stage.id, "cancelled")
                        logs_json.record_end(stage.id, "cancelled")
                        outcome = "cancelled"
                        break
                    if sem_type is not None:
                        await sem_type.acquire()
                        acquired_type = True
                    # cancellation detected while queued for the per-type semaphore
                    if exec_id in self._cancel_flags:
                        self._set_stage_status(state, stage.id, "cancelled")
                        logs_json.record_end(stage.id, "cancelled")
                        outcome = "cancelled"
                        break
                    self._set_stage_status(state, stage.id, "running", clear_error=True)
                    state.current_stage = stage.id
                    self._write_state(state)
                    try:
                        await self._run_stage(exec_id, stage, wf, state, log_writer, logs_json)
                        self._set_stage_status(state, stage.id, "completed")
                        logs_json.record_end(stage.id, "completed")
                    except StageCancelled:
                        self._set_stage_status(state, stage.id, "cancelled")
                        logs_json.record_end(stage.id, "cancelled")
                        outcome = "cancelled"
                        break
                    except StageExecutionError as e:
                        self._set_stage_status(state, stage.id, "failed", error=str(e))
                        logs_json.record_end(stage.id, "failed")
                        outcome = "failed"
                        outcome_error = str(e)
                        break
                    except Exception as e:
                        logger.exception("Unexpected error in stage %s", stage.id)
                        err = StageExecutionError(stage.id, -1, str(e))
                        self._set_stage_status(state, stage.id, "failed", error=str(err))
                        logs_json.record_end(stage.id, "failed")
                        outcome = "failed"
                        outcome_error = str(err)
                        break
                finally:
                    if acquired_type and sem_type is not None:
                        sem_type.release()
                    if acquired_stage and sem_stage is not None:
                        sem_stage.release()

            state.status = outcome  # type: ignore[assignment]
            state.finished_at = datetime.now()
            state.current_stage = None
            if outcome_error is not None:
                state.error = outcome_error
            self._write_state(state)
            log_writer.execution.write(f"\n===== Execution {exec_id} {outcome} =====\n")
            logger.info("Execution %s %s", exec_id, outcome)
        finally:
            log_writer.close()
            logs_json.close()
            self._procs.pop(exec_id, None)
            self._cancel_flags.discard(exec_id)

    # ------------------------------------------------------------------
    # stage execution
    # ------------------------------------------------------------------

    async def _run_stage(
        self,
        exec_id: str,
        stage: WorkflowStage,
        wf: Workflow,
        state: ExecutionState,
        log_writer: _LogWriter,
        logs_json: _LogsJson,
    ) -> None:
        work_dir = Path(state.work_dir)
        wf_dir = self.config.workflows_dir / wf.id
        ctx = ContextManager(work_dir)

        cmd, display_cmd, output_mode, prompt = self._build_cmd(stage, wf_dir, ctx)
        logs_json.record_start(stage.id, stage.name or stage.id, stage.type, display_cmd, prompt)
        header = (
            f"\n===== [{datetime.now().isoformat(timespec='seconds')}] "
            f"Stage: {stage.id} ({stage.type}) =====\n{display_cmd}\n"
        )
        log_writer.execution.write(header)
        # agent 类型的 stage 日志不写 header：命令行在左栏 prompt 区已体现，
        # 右栏日志直接从 agent 输出开始。execution.log 仍保留 header 作分隔。
        if stage.type != "agent":
            log_writer.stage(stage.id).write(header)

        logger.info("Execution %s stage %s: %s", exec_id, stage.id, display_cmd)
        # start_new_session=True puts the subprocess in its own process group
        # so cancel can kill the whole tree (bash -c spawns children like
        # `sleep`/`pi` that would otherwise survive a SIGTERM to bash alone).
        spawn_cmd = self._login_shell_cmd(cmd)
        try:
            proc = await asyncio.create_subprocess_exec(
                *spawn_cmd,
                cwd=str(work_dir),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                env=self._clean_env(),
                start_new_session=True,
                # Large tool outputs (e.g. reading a big file) come back as a single
                # JSON line. The default 64KB StreamReader limit would raise
                # ValueError("Separator is found, but chunk is longer than limit")
                # and kill the reader, leaving the stage hanging forever even after
                # the subprocess exits successfully. Raise it generously.
                limit=64 * 1024 * 1024,
            )
        except FileNotFoundError as e:
            # 例如 SHELL 指向不存在的 shell；127 对应 shell "command not found"
            # 的惯例退出码，避免落入外层 "exit code -1" 的含糊报错。
            raise StageExecutionError(
                stage.id,
                127,
                "",
                message=f"Stage {stage.id!r} failed to start {spawn_cmd[0]!r}: {e}",
            ) from e
        self._procs[exec_id] = proc

        tail_lines: list[str] = []

        def write_log(line: str) -> None:
            log_writer.execution.write(line)
            log_writer.stage(stage.id).write(line)
            tail_lines.append(line)
            if len(tail_lines) > 50:
                tail_lines.pop(0)

        formatter = (
            PiEventFormatter(write_log, log_writer.filter_line) if output_mode == "json" else None
        )

        # A reader task feeds an asyncio.Queue so the main loop can emit
        # heartbeats when the subprocess is silent. Reading in a dedicated task
        # (rather than wait_for on readline directly) keeps the StreamReader
        # free of cancellation-edge cases. The sentinel ``None`` marks EOF.
        line_q: asyncio.Queue[str | None] = asyncio.Queue()

        async def _reader() -> None:
            assert proc.stdout is not None
            try:
                while True:
                    raw = await proc.stdout.readline()
                    if not raw:
                        break
                    line_q.put_nowait(raw.decode("utf-8", errors="replace"))
            finally:
                # Always deliver the EOF sentinel so the main loop can end,
                # even if readline() raised (e.g. an over-long line) or we were
                # cancelled. Without this the stage hangs forever waiting for an
                # EOF that never comes.
                line_q.put_nowait(None)

        reader_task = asyncio.create_task(_reader(), name=f"stage-read-{exec_id}-{stage.id}")

        stage_start = time.monotonic()
        last_heartbeat = stage_start
        # Second-chance time-keeping for the case where the subprocess has exited
        # but the reader is still blocked (a surviving grandchild holds the stdout
        # pipe open, so the reader never delivers EOF).
        exit_seen_at: float | None = None
        while True:
            try:
                line = await asyncio.wait_for(line_q.get(), timeout=0.5)
            except TimeoutError:
                # Cancellation requested: force-kill and bail even if the pipe
                # is still held open by a surviving grandchild (pi's tool/model
                # children may live in a different process group and keep
                # stdout open, so the reader never delivers EOF).
                if exec_id in self._cancel_flags:
                    if proc.returncode is None:
                        logger.info(
                            "Cancellation requested, killing stage %s", stage.id
                        )
                        self._kill_proc_group(proc, signal.SIGKILL)
                    break
                # If the subprocess has exited but the reader hasn't delivered
                # EOF (a grandchild may still hold the pipe open), give it a
                # short grace window to drain any remaining output, then move on
                # instead of waiting forever.
                if proc.returncode is not None:
                    if exit_seen_at is None:
                        exit_seen_at = time.monotonic()
                    elif time.monotonic() - exit_seen_at >= 2.0:
                        break
                else:
                    exit_seen_at = None
                now = time.monotonic()
                if now - last_heartbeat >= HEARTBEAT_INTERVAL:
                    last_heartbeat = now
                    elapsed = int(now - stage_start)
                    if formatter is not None:
                        formatter.flush()
                    write_log(f"… (elapsed {elapsed}s, still running)\n")
                continue
            if line is None:
                break
            last_heartbeat = time.monotonic()
            if formatter is not None:
                formatter.handle_line(line)
            else:
                write_log(log_writer.filter_line(line))

        if formatter is not None:
            formatter.finish()

        # Reap the process without ever blocking forever on it.
        try:
            await asyncio.wait_for(proc.wait(), timeout=5)
        except TimeoutError:
            self._kill_proc_group(proc, signal.SIGKILL)
            with contextlib.suppress(Exception):
                await proc.wait()
        # The reader may still be blocked on a pipe held open by a surviving
        # grandchild; cancel it rather than waiting indefinitely. If it already
        # finished (normal EOF or a crash), retrieve its exception if any so we
        # don't log a noisy "Task exception was never retrieved".
        if not reader_task.done():
            with contextlib.suppress(asyncio.CancelledError):
                reader_task.cancel()
                await reader_task
        else:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                reader_task.exception()
        self._procs.pop(exec_id, None)

        tail = "".join(tail_lines).strip()
        if proc.returncode != 0:
            if exec_id in self._cancel_flags:
                raise StageCancelled(stage.id)
            # returncode is non-None here (we just compared != 0), but help the
            # type checker since asyncio Process.returncode is int | None.
            rc = proc.returncode if proc.returncode is not None else -1
            raise StageExecutionError(stage.id, rc, tail)
        # pi exits with code 0 even when every model API call failed and all
        # auto-retry attempts were exhausted (e.g. a 429 quota error). The
        # PiEventFormatter tracks that case; treat it as a stage failure so we
        # don't misleadingly mark an agent stage "completed" with no output.
        if formatter is not None and formatter.agent_failed:
            err = formatter.last_error or "agent settled with errors (all retries exhausted)"
            raise StageExecutionError(stage.id, 0, f"{tail}\n[agent failed: {err}]")

    def _build_cmd(
        self, stage: WorkflowStage, wf_dir: Path, ctx: ContextManager
    ) -> tuple[list[str], str, str, str | None]:
        """Build the subprocess command for a stage.

        Returns ``(cmd_list, display, output_mode, prompt)`` where ``output_mode``
        is ``"json"`` for pi agent stages (event stream parsed into progress
        lines), ``"text"`` for everything else (raw line passthrough), and
        ``prompt`` is the rendered prompt for agent stages (``None`` otherwise).
        """
        match stage.type:
            case "script":
                if not stage.script:
                    raise StageExecutionError(stage.id, -1, "'script' is required")
                script_path = wf_dir / stage.script
                cmd = [
                    "uv",
                    "run",
                    "--project",
                    str(wf_dir),
                    "--",
                    "python",
                    str(script_path),
                ]
                return cmd, " ".join(cmd), "text", None
            case "bash":
                rendered = ctx.render(stage.run or "", stage.id)
                display = f"bash -c {rendered!r}"
                return ["bash", "-c", rendered], display, "text", None
            case "agent":
                engine = stage.engine or "pi"
                if not stage.prompt:
                    raise StageExecutionError(stage.id, -1, "'prompt' is required")
                prompt_path = wf_dir / stage.prompt
                rendered_prompt = ctx.render_file(prompt_path, stage.id)
                if engine == "pi":
                    # --mode json streams events (tool calls, text/thinking
                    # deltas) as they happen, so the log shows real-time
                    # progress instead of going silent until the final answer.
                    cmd = ["pi", "--mode", "json", "--no-session", "--approve"]
                    if stage.model:
                        cmd += ["--model", stage.model]
                    if stage.thinking:
                        cmd += ["--thinking", stage.thinking]
                    cmd.append(rendered_prompt)
                    display = (
                        f"pi --mode json --no-session --approve"
                        f" <prompt:{len(rendered_prompt)} chars>"
                    )
                    if stage.model:
                        display += f" --model {stage.model}"
                    if stage.thinking:
                        display += f" --thinking {stage.thinking}"
                    return cmd, display, "json", rendered_prompt
                raise StageExecutionError(stage.id, -1, f"unknown agent engine: {engine}")
            case _:
                raise StageExecutionError(stage.id, -1, f"unknown stage type: {stage.type}")

    # ------------------------------------------------------------------
    # helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _in_range(stage_id: str, stage_range: list[str] | None) -> bool:
        return stage_range is None or stage_id in stage_range

    def _stage_semaphore(self, workflow_id: str, stage: WorkflowStage) -> asyncio.Semaphore | None:
        """Return (creating if needed) the shared concurrency semaphore for a stage.

        Semaphores are keyed by ``(workflow_id, stage_id)`` and shared across all
        executions of that workflow: when many executions run in parallel, at
        most ``stage.concurrency`` of them may be inside this stage at once,
        protecting rate-limited downstream APIs (e.g. agent LLM endpoints) under
        batch runs. Returns ``None`` when the stage sets no concurrency limit
        (the caller then skips acquire/release entirely).

        The capacity is fixed at first creation; editing ``concurrency`` in
        ``workflow.yaml`` takes effect after a server restart. This is
        acceptable since workflow definitions change rarely and the set of
        (workflow, stage) keys is small.
        """
        limit = stage.concurrency
        if limit is None:
            return None
        key = (workflow_id, stage.id)
        sem = self._semaphores.get(key)
        if sem is None:
            sem = asyncio.Semaphore(limit)
            self._semaphores[key] = sem
        return sem

    def _type_semaphore(self, stage_type: str) -> asyncio.Semaphore | None:
        """Return the shared per-type concurrency semaphore for a stage type.

        Semaphores are keyed by stage type and shared across **all** workflows /
        executions: at most N stages of this type may run concurrently at once,
        protecting shared downstream resources (e.g. agent LLM endpoints) under
        batch runs. Returns ``None`` when the type has no cap (unlimited).

        Created eagerly at startup from the loaded user settings
        (``~/.my_workflow/config.json``). The whole dict is recreated live by
        :meth:`apply_type_concurrency` when the user edits the caps via
        ``PUT /api/settings`` (no server restart needed); the transition
        caveat is documented there.
        """
        return self._type_semaphores.get(stage_type)

    def apply_type_concurrency(self, by_type: dict[str, int | None]) -> None:
        """Recreate the per-type semaphores from a new ``by_type`` map.

        Replaces ``_type_semaphores`` wholesale. Called from the
        ``PUT /api/settings`` route after persisting the new settings, so cap
        edits take effect immediately without a disruptive server restart
        (which would kill running executions).

        Transition semantics: a stage resolves its semaphore object once
        (synchronously, before any ``await``) and then acquires / releases
        *that* object. Stages that resolved before this swap keep using the
        old semaphore (and release it on finish); stages starting after use
        the new one. During the brief transition the concurrent count for a
        type may transiently exceed either cap by the number of stages
        in-flight at swap time, then converges. Acceptable for a local
        single-user tool; the alternative (restart) is worse.
        """
        new_sems: dict[str, asyncio.Semaphore] = {}
        for type_, limit in by_type.items():
            if isinstance(limit, int) and not isinstance(limit, bool) and limit >= 1:
                new_sems[type_] = asyncio.Semaphore(limit)
        self._type_semaphores = new_sems

    @staticmethod
    def _find_stage(state: ExecutionState, stage_id: str) -> StageState | None:
        for st in state.stages:
            if st.id == stage_id:
                return st
        return None

    @staticmethod
    def _kill_proc_group(proc: asyncio.subprocess.Process, sig: int) -> None:
        """Send a signal to the subprocess's whole process group.

        The subprocess was started with ``start_new_session=True``, so its pid
        is its process-group id. Killing the group ensures children spawned by
        ``bash -c``/``pi`` (e.g. ``sleep``, the model CLI) die too -- a plain
        ``proc.terminate()`` would only kill the shell, leaving grandchildren
        holding the stdout pipe open.
        """
        if proc.pid is None:
            return
        try:
            os.killpg(os.getpgid(proc.pid), sig)
        except (ProcessLookupError, PermissionError):
            # Already gone or not ours; fall back to a direct signal.
            with contextlib.suppress(ProcessLookupError):
                proc.send_signal(sig)

    @staticmethod
    def _login_shell_cmd(cmd: list[str]) -> list[str]:
        """将 stage 命令包进登录 shell 执行。

        服务端可能由 GUI App / launchd 拉起，环境是 launchd 的最小 PATH
        （缺少 ~/.local/bin、nvm 等用户自装工具目录），直接 spawn 会导致
        ``uv``/``pi`` 等命令 FileNotFoundError。统一经 ``$SHELL -l -i -c``
        运行：加载 /etc/zprofile、~/.zprofile、~/.zshrc 后，stage 获得
        与用户在终端手动运行完全一致的环境（PATH、API key 等）。

        - ``-c`` 语义下退出码透传；
        - ``-i`` 且无 tty 时 job control 自动关闭，子命令留在同一进程组，
          ``os.killpg`` 取消依然有效。
        """
        shell = os.environ.get("SHELL") or "/bin/zsh"
        return [shell, "-l", "-i", "-c", shlex.join(cmd)]

    @staticmethod
    def _clean_env() -> dict[str, str]:
        """Return a clean environment for subprocesses.

        The server itself usually runs inside a uv-managed venv; leaking
        ``VIRTUAL_ENV`` / ``PYTHONPATH`` / ``UV_*`` into a workflow's own
        ``uv run`` would pollute or break that project's environment. PATH is
        kept as-is (stages run via a login shell, see ``_login_shell_cmd``,
        which rebuilds PATH from the shell init files); only the
        Python-venv-specific variables are stripped.
        """
        env = {k: v for k, v in os.environ.items()}
        for key in (
            "VIRTUAL_ENV",
            "PYTHONPATH",
            "PYTHONHOME",
            "UV_PROJECT_ENVIRONMENT",
            "UV_CACHE_DIR",
        ):
            env.pop(key, None)
        return env

    def _set_stage_status(
        self,
        state: ExecutionState,
        stage_id: str,
        status: str,
        error: str | None = None,
        clear_error: bool = False,
    ) -> None:
        for st in state.stages:
            if st.id == stage_id:
                st.status = status  # type: ignore[assignment]
                if status == "running":
                    st.started_at = datetime.now()
                elif status in ("completed", "failed", "cancelled", "skipped"):
                    st.finished_at = datetime.now()
                if clear_error:
                    st.error = None
                elif error is not None:
                    st.error = error
                break
        self._write_state(state)

    def _write_state(self, state: ExecutionState) -> None:
        """Atomically persist state.json."""
        state_path = Path(state.exec_dir) / "state.json"
        state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = state_path.with_suffix(".json.tmp")
        tmp.write_text(state.model_dump_json(indent=2), encoding="utf-8")
        os.replace(tmp, state_path)

    def _gen_exec_id(self, workflow_id: str) -> str:
        ts = datetime.now().strftime("%Y%m%d_%H%M%S")
        rand = secrets.token_hex(3)
        return f"{workflow_id}_{ts}_{rand}"

    @staticmethod
    def _render_execution_title(ctx: ContextManager, template: str) -> str | None:
        """Render the workflow's ``execution_title`` template against the
        execution context.

        Best-effort: any rendering error (missing variable, bad syntax) is
        logged and returns ``None`` so execution creation still succeeds and
        the client falls back to showing the execution id. An empty/whitespace
        result is also treated as ``None``.
        """
        try:
            rendered = ctx.render(template, "<execution_title>")
        except Exception:
            logger.exception("Failed to render execution_title template; falling back to id")
            return None
        rendered = rendered.strip()
        return rendered or None

    def _validate_stage_range(self, wf: Workflow, stage_range: list[str] | None) -> None:
        if stage_range is None:
            return
        ids = wf.stage_ids
        if not stage_range:
            raise ExecutionStateError("stage_range must not be empty")
        for sid in stage_range:
            if sid not in ids:
                raise ExecutionStateError(f"stage {sid!r} not found in workflow {wf.id!r}")
        # must be a contiguous subsequence (in workflow order)
        first_idx = ids.index(stage_range[0])
        for i, sid in enumerate(stage_range):
            if first_idx + i >= len(ids) or ids[first_idx + i] != sid:
                raise ExecutionStateError(
                    f"stage_range must be a contiguous subsequence; got {stage_range}"
                )


class _LogWriter:
    """Holds the merged execution.log handle + lazily-opened per-stage handles."""

    # Strip ANSI/OSC terminal escape sequences (e.g. pi's `]777;notify;...`)
    # from subprocess output so logs stay clean.
    _ANSI_RE = re.compile(r"\x1b\][0-9;]*;.*?(?:\x07|\x1b\\)|\x1b\[[0-9;]*[A-Za-z]")

    def __init__(self, logs_dir: Path) -> None:
        self.logs_dir = logs_dir
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.execution = (self.logs_dir / "execution.log").open("a", encoding="utf-8")
        self._stage_files: dict[str, object] = {}

    def _filter(self, line: str) -> str:
        return self._ANSI_RE.sub("", line)

    def filter_line(self, line: str) -> str:
        """Strip terminal escape sequences from a subprocess output line."""
        return self._ANSI_RE.sub("", line)

    def stage(self, stage_id: str) -> _StageHandle:
        if stage_id not in self._stage_files:
            f = (self.logs_dir / f"{stage_id}.log").open("a", encoding="utf-8")
            self._stage_files[stage_id] = f
        return _StageHandle(self._stage_files[stage_id])

    def close(self) -> None:
        with contextlib.suppress(Exception):
            self.execution.close()
        for f in self._stage_files.values():
            with contextlib.suppress(Exception):
                f.close()  # type: ignore[union-attr]


class _StageHandle:
    def __init__(self, file: object) -> None:
        self._file = file

    def write(self, line: str) -> None:
        try:
            self._file.write(line)  # type: ignore[union-attr]
            self._file.flush()  # type: ignore[union-attr]
        except Exception:
            logger.exception("Failed writing stage log")


class _LogsJson:
    """Records each stage's command / prompt into ``logs.json``.

    One entry per stage (in workflow order) with the command that was actually
    run (``command``) and, for agent stages, the rendered prompt (``prompt``), so
    users can inspect / replay what happened without reading subprocess logs.
    The file is rewritten atomically on every change: it is always a valid,
    up-to-date snapshot (mirrors the ExecutionState philosophy).
    """

    def __init__(self, path: Path, state: ExecutionState) -> None:
        self.path = path
        self._header = {
            "execution_id": state.id,
            "workflow_id": state.workflow_id,
            "workflow_name": state.workflow_name,
            "created_at": state.created_at.isoformat(timespec="seconds"),
        }
        self._stages: dict[str, dict[str, object]] = {}
        # On an in-place resume the file already exists from the previous run.
        # Load those entries so already-completed stages keep their recorded
        # command/prompt; only the re-run stages get overwritten below.
        if path.exists():
            try:
                data = json.loads(path.read_text("utf-8"))
                for entry in data.get("stages", []):
                    if isinstance(entry, dict) and isinstance(entry.get("id"), str):
                        self._stages[entry["id"]] = entry
            except Exception:
                logger.exception("Failed to load existing logs.json at %s", path)
                self._stages = {}

    def record_skipped(self, stage_id: str, name: str, type_: str) -> None:
        """Seed a stage entry as skipped (overwritten by record_start later).

        Preserves an existing entry (e.g. a completed stage from a prior run on
        an in-place resume) instead of clobbering it with a bare skipped stub.
        """
        if stage_id in self._stages:
            return
        self._stages[stage_id] = {
            "id": stage_id,
            "name": name,
            "type": type_,
            "command": None,
            "prompt": None,
            "status": "skipped",
            "started_at": None,
            "finished_at": None,
        }
        self._write()

    def record_start(
        self,
        stage_id: str,
        name: str,
        type_: str,
        command: str | None,
        prompt: str | None,
    ) -> None:
        """Record the command/prompt right before the stage starts running."""
        self._stages[stage_id] = {
            "id": stage_id,
            "name": name,
            "type": type_,
            "command": command,
            "prompt": prompt,
            "status": "running",
            "started_at": datetime.now().isoformat(timespec="seconds"),
            "finished_at": None,
        }
        self._write()

    def record_end(self, stage_id: str, status: str) -> None:
        """Mark a stage's terminal status and finish time."""
        entry = self._stages.get(stage_id)
        if entry is None:
            return
        entry["status"] = status
        entry["finished_at"] = datetime.now().isoformat(timespec="seconds")
        self._write()

    def close(self) -> None:
        """Final flush; safe to call multiple times / on failure."""
        with contextlib.suppress(Exception):
            self._write()

    def _write(self) -> None:
        data = {**self._header, "stages": list(self._stages.values())}
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, self.path)
