"""Tests for PiEventFormatter error handling (API 429 / auto-retry exhaustion).

pi exits with code 0 even when every model API call fails and all auto-retry
attempts are exhausted. PiEventFormatter must (a) surface the error reason in
the log and (b) expose ``agent_failed`` so the execution manager can mark the
stage failed despite the zero return code.
"""

from __future__ import annotations

import json

from app.pi_events import PiEventFormatter


def _strip(s: str) -> str:
    return s


def _make() -> tuple[PiEventFormatter, list[str]]:
    out: list[str] = []

    def write(line: str) -> None:
        out.append(line)

    return PiEventFormatter(write, _strip), out


def _line(evt: dict) -> str:
    return json.dumps(evt, ensure_ascii=False)


def test_no_error_keeps_agent_failed_false() -> None:
    f, out = _make()
    f.handle_line(_line({"type": "agent_start"}))
    f.handle_line(
        _line(
            {
                "type": "message_end",
                "message": {"role": "assistant", "stopReason": "end", "content": []},
            }
        )
    )
    f.handle_line(_line({"type": "agent_end", "messages": [], "willRetry": False}))
    f.finish()
    assert f.agent_failed is False
    assert "🤖 agent started" in "".join(out)
    assert "🤖 agent finished" in "".join(out)


def test_message_end_error_is_surfaced_and_recorded() -> None:
    f, out = _make()
    f.handle_line(_line({"type": "agent_start"}))
    err = '429 {"error":{"code":"AccountQuotaExceeded","message":"quota exceeded"}}'
    f.handle_line(
        _line(
            {
                "type": "message_end",
                "message": {"role": "assistant", "stopReason": "error", "errorMessage": err},
            }
        )
    )
    f.finish()
    assert f.last_error is not None
    assert "AccountQuotaExceeded" in f.last_error
    log = "".join(out)
    assert "⚠ API error" in log
    assert "AccountQuotaExceeded" in log


def test_auto_retry_exhausted_marks_failed_and_logs_reason() -> None:
    f, out = _make()
    f.handle_line(_line({"type": "agent_start"}))
    err = '429 {"error":{"code":"AccountQuotaExceeded","message":"quota exceeded Request id: abc"}}'
    f.handle_line(
        _line(
            {
                "type": "message_end",
                "message": {"role": "assistant", "stopReason": "error", "errorMessage": err},
            }
        )
    )
    f.handle_line(_line({"type": "agent_end", "messages": [], "willRetry": True}))
    f.handle_line(
        _line({"type": "auto_retry_start", "attempt": 1, "maxAttempts": 3, "delayMs": 2000})
    )
    f.handle_line(
        _line(
            {
                "type": "auto_retry_end",
                "success": False,
                "attempt": 3,
                "finalError": err,
            }
        )
    )
    f.handle_line(_line({"type": "agent_settled"}))
    f.finish()
    assert f.agent_failed is True
    log = "".join(out)
    assert "↻ retrying (attempt 1)" in log
    assert "✗ retry exhausted" in log
    # Request id noise should be dropped.
    assert "Request id" not in log


def test_auto_retry_succeeded_clears_failure() -> None:
    f, out = _make()
    f.handle_line(_line({"type": "agent_start"}))
    err = '429 {"error":{"code":"AccountQuotaExceeded","message":"quota exceeded"}}'
    f.handle_line(
        _line(
            {
                "type": "message_end",
                "message": {"role": "assistant", "stopReason": "error", "errorMessage": err},
            }
        )
    )
    f.handle_line(_line({"type": "agent_end", "messages": [], "willRetry": True}))
    f.handle_line(
        _line({"type": "auto_retry_start", "attempt": 1, "maxAttempts": 3, "delayMs": 2000})
    )
    # Second attempt succeeds: a normal message_end with no error...
    f.handle_line(
        _line(
            {
                "type": "message_end",
                "message": {"role": "assistant", "stopReason": "end", "content": []},
            }
        )
    )
    f.handle_line(_line({"type": "agent_end", "messages": [], "willRetry": False}))
    f.handle_line(_line({"type": "auto_retry_end", "success": True, "attempt": 1}))
    f.finish()
    assert f.agent_failed is False
    log = "".join(out)
    assert "✓ retry succeeded" in log


def test_agent_end_no_retry_with_error_marks_failed() -> None:
    """A single failed turn with no retry still marks the agent failed."""
    f, _out = _make()
    f.handle_line(_line({"type": "agent_start"}))
    err = '401 {"error":{"code":"Unauthorized","message":"bad key"}}'
    f.handle_line(
        _line(
            {
                "type": "message_end",
                "message": {"role": "assistant", "stopReason": "error", "errorMessage": err},
            }
        )
    )
    f.handle_line(_line({"type": "agent_end", "messages": [], "willRetry": False}))
    f.finish()
    assert f.agent_failed is True
    assert "Unauthorized" in (f.last_error or "")


def test_compact_error_drops_request_id() -> None:
    f = PiEventFormatter(lambda _l: None, _strip)
    body = {
        "error": {
            "code": "AccountQuotaExceeded",
            "message": (
                "You exceeded quota. "
                "Request id: 021785915535015c8a0c16a28572c60fb8fc2dfe431eb5d38f1ab"
            ),
            "type": "TooManyRequests",
        }
    }
    raw = f"429 {json.dumps(body)}"
    out = f._compact_error(raw)  # noqa: SLF001
    assert "429" in out
    assert "AccountQuotaExceeded" in out
    assert "Request id" not in out
