"""Pi JSON event stream -> human-readable log lines.

When agent stages run pi in ``--mode json``, pi emits one JSON event per line
to stdout *as they occur* (agent lifecycle, tool calls, text/thinking deltas).
This module turns those events into concise, readable log lines so the
execution log shows real-time progress -- what the agent is doing right now --
instead of going silent until the final answer (the "is it stuck?" problem).

Non-JSON lines (pi stderr noise, stray ANSI) are passed through, ANSI-stripped.

Event reference: pi docs/json.md + AgentEvent type in @earendil-works/pi-agent-core.
Field names are taken from pi's TypeScript definitions; parsing is defensive
(``dict.get`` everywhere) so future/unknown events never crash the stream.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable

logger = logging.getLogger(__name__)


class PiEventFormatter:
    """Consume pi ``--mode json`` lines; emit human-readable lines via ``on_output``.

    Assistant text deltas are streamed line-buffered (complete lines only) so the
    log stays line-oriented. Thinking content is suppressed (only a marker is
    emitted) because it is verbose. Tool calls are summarised to one line each.
    """

    def __init__(
        self,
        on_output: Callable[[str], None],
        ansi_strip: Callable[[str], str],
    ) -> None:
        self._write = on_output
        self._strip = ansi_strip
        self._text_buf = ""
        self._thinking_open = False

    # ------------------------------------------------------------------
    # public
    # ------------------------------------------------------------------
    def handle_line(self, raw: str) -> None:
        # Strip ANSI/OSC sequences first: pi occasionally prefixes a line with an
        # OSC notify sequence (e.g. ``\x1b]777;notify;Pi;...\x07``) that would
        # break JSON parsing, and stderr noise carries ANSI too.
        cleaned = self._strip(raw)
        stripped = cleaned.strip()
        if not stripped:
            return
        try:
            evt = json.loads(stripped)
        except json.JSONDecodeError:
            # Non-JSON (stderr noise); pass through, already ANSI-stripped.
            self._flush_text()
            self._write(cleaned)
            return
        if not isinstance(evt, dict):
            return
        try:
            self._handle(evt)
        except Exception:
            logger.exception("Failed to format pi event: %s", stripped[:200])

    def finish(self) -> None:
        """Flush any buffered partial text (call after the stream ends)."""
        self._flush_text()

    def flush(self) -> None:
        """Flush buffered partial text; used before out-of-band writes (heartbeats)."""
        self._flush_text()

    # ------------------------------------------------------------------
    # event dispatch
    # ------------------------------------------------------------------
    def _handle(self, evt: dict) -> None:
        t = evt.get("type")
        if t == "agent_start":
            self._flush_text()
            self._write("🤖 agent started\n")
        elif t == "agent_end":
            self._flush_text()
            self._write("🤖 agent finished\n")
        elif t == "turn_start":
            pass
        elif t == "turn_end":
            self._flush_text()
        elif t == "message_start":
            pass
        elif t == "message_update":
            self._on_message_update(evt)
        elif t == "message_end":
            self._flush_text()
        elif t == "tool_execution_start":
            self._flush_text()
            self._write(self._fmt_tool_start(evt))
        elif t == "tool_execution_update":
            pass
        elif t == "tool_execution_end":
            self._flush_text()
            line = self._fmt_tool_end(evt)
            if line:
                self._write(line)
        elif t == "compaction_start":
            self._flush_text()
            self._write("♻ compacting context…\n")
        elif t == "auto_retry_start":
            self._flush_text()
            self._write(f"↻ retrying (attempt {evt.get('attempt')})…\n")
        # session / queue_update / compaction_end / auto_retry_end / ... : ignored

    def _on_message_update(self, evt: dict) -> None:
        ame = evt.get("assistantMessageEvent")
        if not isinstance(ame, dict):
            return
        at = ame.get("type")
        if at == "thinking_start":
            if not self._thinking_open:
                self._flush_text()
                self._write("💭 thinking…\n")
                self._thinking_open = True
        elif at == "thinking_delta":
            pass  # suppress verbose thinking content
        elif at == "thinking_end":
            self._thinking_open = False
        elif at == "text_delta":
            delta = ame.get("delta") or ""
            if delta:
                self._feed_text(delta)
        # text_start / text_end / toolcall_* : ignored (tool calls shown at execution_start)

    # ------------------------------------------------------------------
    # text streaming (line-buffered)
    # ------------------------------------------------------------------
    def _feed_text(self, delta: str) -> None:
        self._text_buf += delta
        while "\n" in self._text_buf:
            idx = self._text_buf.index("\n") + 1
            self._write(self._text_buf[:idx])
            self._text_buf = self._text_buf[idx:]

    def _flush_text(self) -> None:
        self._thinking_open = False
        if self._text_buf:
            self._write(self._text_buf + "\n")
            self._text_buf = ""

    # ------------------------------------------------------------------
    # tool formatting
    # ------------------------------------------------------------------
    def _fmt_tool_start(self, evt: dict) -> str:
        name = evt.get("toolName") or "?"
        args = evt.get("args")
        detail = self._summarize_args(name, args if isinstance(args, dict) else {})
        return f"🔧 {name}: {detail}\n" if detail else f"🔧 {name}\n"

    def _fmt_tool_end(self, evt: dict) -> str:
        name = evt.get("toolName") or "?"
        is_error = bool(evt.get("isError"))
        text = self._extract_result_text(evt.get("result"))
        if is_error:
            first = (text or "error").strip().splitlines()
            return f"  ⚠ {first[0] if first else 'error'}\n"
        if name == "bash" and text:
            return self._indent(text, "  │ ")
        # read / write / edit / ... : the start line is enough on success
        return ""

    @staticmethod
    def _summarize_args(name: str, args: dict) -> str:
        if name == "read":
            return str(args.get("path") or "")
        if name == "write":
            p = str(args.get("path") or "")
            if not p:
                return ""
            content = str(args.get("content") or "")
            n = content.count("\n") + (1 if content else 0)
            return f"{p} ({n} lines)"
        if name == "edit":
            p = str(args.get("path") or "")
            if not p:
                return ""
            edits = args.get("edits")
            n = len(edits) if isinstance(edits, list) else 0
            return f"{p} ({n} edits)"
        if name == "bash":
            return str(args.get("command") or "")
        # generic: first string-valued arg
        for v in args.values():
            if isinstance(v, str) and v:
                return v
        return ""

    @staticmethod
    def _extract_result_text(result: object) -> str:
        if isinstance(result, str):
            return result
        if not isinstance(result, dict):
            return ""
        content = result.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts: list[str] = []
            for c in content:
                if isinstance(c, dict) and c.get("type") == "text":
                    parts.append(str(c.get("text") or ""))
            return "".join(parts)
        return ""

    @staticmethod
    def _indent(text: str, prefix: str) -> str:
        if not text:
            return ""
        lines = text.split("\n")
        if lines and lines[-1] == "":
            lines.pop()
        return "".join(f"{prefix}{ln}\n" for ln in lines)
