"""Log streaming: async tail + SSE generator.

Tails ``logs/execution.log`` (merged) or ``logs/{stage}.log`` (per-stage) from
a byte offset, yielding new lines as SSE ``data`` events. Awaits
``asyncio.sleep`` between polls (instead of blocking a thread) so a long-lived
SSE connection no longer occupies a worker thread. Stops when the watched
target finishes and the file is fully consumed, then emits a ``done`` event.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from .execution_manager import ExecutionManager
from .models import ExecutionState

logger = logging.getLogger(__name__)

POLL_INTERVAL = 0.3
IDLE_TIMEOUT = 300  # seconds with no new data before giving up


class LogStreamer:
    def __init__(self, execution_manager: ExecutionManager) -> None:
        self.em = execution_manager

    async def stream(self, exec_id: str, stage: str | None = None, offset: int = 0):
        """Async generator yielding SSE-formatted strings.

        If ``stage`` is given, tails ``logs/{stage}.log`` and stops when that
        stage reaches a terminal status; otherwise tails the merged
        ``execution.log`` and stops when the whole execution finishes.

        ``offset`` is the starting byte offset; clients pass the file size
        returned by GET /logs so SSE only yields bytes written after the
        history fetch (no overlap with history, no gap between the two).
        """
        state = self.em.get(exec_id)
        log_path = Path(state.exec_dir) / "logs" / (f"{stage}.log" if stage else "execution.log")
        offset = offset
        idle = 0.0

        while True:
            # read new bytes if available
            new_text = ""
            if log_path.exists():
                size = log_path.stat().st_size
                if size > offset:
                    with log_path.open("r", encoding="utf-8") as f:
                        f.seek(offset)
                        new_text = f.read()
                        offset = f.tell()
                    idle = 0.0
                else:
                    idle += POLL_INTERVAL
            else:
                idle += POLL_INTERVAL

            if new_text:
                for line in new_text.splitlines(keepends=True):
                    # strip trailing newline; SSE data is per line
                    payload = line.rstrip("\n").rstrip("\r")
                    yield f"data: {payload}\n\n"

            # stop condition: the watched target is finished and no more bytes
            state = self.em.get(exec_id)
            if self._is_done(state, stage) and not new_text:
                yield "event: done\ndata: {}\n\n"
                return

            if idle > IDLE_TIMEOUT:
                yield 'event: done\ndata: {"reason":"timeout"}\n\n'
                return

            await asyncio.sleep(POLL_INTERVAL)

    @staticmethod
    def _is_done(state: ExecutionState, stage: str | None) -> bool:
        """Whether the watched target (whole execution or a single stage) is over."""
        if stage is None:
            return state.status in ("completed", "failed", "cancelled")
        for st in state.stages:
            if st.id == stage:
                return st.status in ("completed", "failed", "cancelled", "skipped")
        return False
