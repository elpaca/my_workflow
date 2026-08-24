"""Tests for the two-layered concurrency model in ``ExecutionManager``.

Layer 1 (per-stage, from ``workflow.yaml`` ``concurrency``) and Layer 2
(per-type, from ``config.json`` ``concurrency.by_type``) compose additively:
a stage must acquire *both* semaphores (when set) before running. These tests
assert the timing of concurrent bash-sleep executions under each combination.
"""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path

import pytest

from app.config import Config
from app.execution_manager import ExecutionManager
from app.settings import UserSettings
from app.workflow_manager import WorkflowManager

# timing tolerances (seconds) -- generous to avoid CI flakiness on slow machines
SLEEP = 0.5
PARALLEL_MAX = 1.0  # 5x0.5s in parallel must finish well under this
THROTTLED_MIN = 1.0  # 5x0.5s with cap=2 -> ~1.5s -> at least 2 waves
THROTTLED_MAX = 2.5


@pytest.fixture(autouse=True)
def fast_shell(monkeypatch: pytest.MonkeyPatch) -> None:
    """stage 经登录 shell 启动（见 ``_login_shell_cmd``）。

    测试换用 /bin/sh：避免加载开发者本机的 ~/.zshrc（nvm/conda 等
    初始化数百毫秒），否则计时断言会被 rc 文件开销打破。
    """
    monkeypatch.setenv("SHELL", "/bin/sh")


def _make_config(tmp_path: Path) -> Config:
    """Config pointing at a temp runtime root (no real ~/.my_workflow touched)."""
    os.environ["MY_WORKFLOW_HOME"] = str(tmp_path)
    config = Config.from_env()
    config.ensure_dirs()
    return config


def _make_sleeper_wf(config: Config, *, concurrency: int | None = None) -> None:
    """Create a one-stage bash workflow that sleeps for SLEEP seconds."""
    wfdir = config.workflows_dir / "sleeper"
    wfdir.mkdir(parents=True, exist_ok=True)
    conc_line = f"\n    concurrency: {concurrency}" if concurrency is not None else ""
    yaml = (
        f"name: sleeper\nstages:\n  - id: sleep\n"
        f"    type: bash\n    run: sleep {SLEEP}{conc_line}\n"
    )
    (wfdir / "workflow.yaml").write_text(yaml, encoding="utf-8")


def _write_settings(config: Config, by_type: dict[str, int | None]) -> UserSettings:
    (config.root / "config.json").write_text(
        json.dumps({"concurrency": {"by_type": by_type}}), encoding="utf-8"
    )
    return UserSettings.load(config.settings_path)


def _run_five(em: ExecutionManager) -> float:
    """Launch 5 sleeper executions concurrently, return wall-clock elapsed."""

    async def go() -> None:
        states = [em.create_execution("sleeper", {}, None, None) for _ in range(5)]
        await asyncio.gather(*[em._tasks[s.id] for s in states])  # type: ignore[index]

    t0 = time.monotonic()
    asyncio.run(go())
    return time.monotonic() - t0


def test_type_semaphore_created_from_settings(tmp_path: Path) -> None:
    config = _make_config(tmp_path)
    settings = _write_settings(config, {"agent": 8, "script": 2, "bash": None})
    em = ExecutionManager(config, WorkflowManager(config.workflows_dir), settings)
    # agent + script have caps -> semaphores; bash None -> no semaphore
    assert set(em._type_semaphores.keys()) == {"agent", "script"}
    assert em._type_semaphore("agent") is not None
    assert em._type_semaphore("script") is not None
    assert em._type_semaphore("bash") is None


def test_default_no_cap_runs_in_parallel(tmp_path: Path) -> None:
    """Default settings (bash unlimited): 5 sleeps run concurrently (~0.5s)."""
    config = _make_config(tmp_path)
    _make_sleeper_wf(config)
    settings = UserSettings.load(config.settings_path)  # writes defaults, bash=None
    assert settings.type_limit("bash") is None
    em = ExecutionManager(config, WorkflowManager(config.workflows_dir), settings)
    em.recover()
    elapsed = _run_five(em)
    assert elapsed < PARALLEL_MAX, f"expected parallel (~{SLEEP}s), took {elapsed:.2f}s"


def test_type_level_cap_throttles(tmp_path: Path) -> None:
    """Per-type cap bash=2: 5 sleeps throttle to ~1.5s (3 waves)."""
    config = _make_config(tmp_path)
    _make_sleeper_wf(config)
    settings = _write_settings(config, {"bash": 2})
    em = ExecutionManager(config, WorkflowManager(config.workflows_dir), settings)
    em.recover()
    elapsed = _run_five(em)
    assert THROTTLED_MIN <= elapsed < THROTTLED_MAX, (
        f"type cap bash=2 should throttle to ~1.5s, took {elapsed:.2f}s"
    )


def test_stage_level_cap_still_works(tmp_path: Path) -> None:
    """Per-stage cap=2 (type unlimited): existing behaviour preserved (~1.5s)."""
    config = _make_config(tmp_path)
    _make_sleeper_wf(config, concurrency=2)
    settings = UserSettings.load(config.settings_path)  # bash unlimited
    em = ExecutionManager(config, WorkflowManager(config.workflows_dir), settings)
    em.recover()
    elapsed = _run_five(em)
    assert THROTTLED_MIN <= elapsed < THROTTLED_MAX, (
        f"stage cap=2 should throttle to ~1.5s, took {elapsed:.2f}s"
    )


def test_layers_compose_tighter_type_wins(tmp_path: Path) -> None:
    """Stage cap=4 (loose) + type cap bash=2 (tight): the tighter cap wins (~1.5s)."""
    config = _make_config(tmp_path)
    _make_sleeper_wf(config, concurrency=4)
    settings = _write_settings(config, {"bash": 2})
    em = ExecutionManager(config, WorkflowManager(config.workflows_dir), settings)
    em.recover()
    elapsed = _run_five(em)
    assert THROTTLED_MIN <= elapsed < THROTTLED_MAX, (
        f"layered caps (stage=4,type=2) should throttle to ~1.5s, took {elapsed:.2f}s"
    )


def test_layers_compose_tighter_stage_wins(tmp_path: Path) -> None:
    """Stage cap=2 (tight) + type cap bash=4 (loose): the tighter cap wins (~1.5s)."""
    config = _make_config(tmp_path)
    _make_sleeper_wf(config, concurrency=2)
    settings = _write_settings(config, {"bash": 4})
    em = ExecutionManager(config, WorkflowManager(config.workflows_dir), settings)
    em.recover()
    elapsed = _run_five(em)
    assert THROTTLED_MIN <= elapsed < THROTTLED_MAX, (
        f"layered caps (stage=2,type=4) should throttle to ~1.5s, took {elapsed:.2f}s"
    )


def test_apply_type_concurrency_live_update(tmp_path: Path) -> None:
    """apply_type_concurrency() recreates the semaphores without a restart.

    Start unlimited (bash=None -> no semaphore), apply bash=2 live, and verify
    5 sleeps now throttle to ~1.5s. Also checks the dict is fully replaced
    (a type dropped to None removes its semaphore).
    """
    config = _make_config(tmp_path)
    _make_sleeper_wf(config)
    settings = UserSettings.load(config.settings_path)  # bash unlimited
    em = ExecutionManager(config, WorkflowManager(config.workflows_dir), settings)
    em.recover()
    assert em._type_semaphore("bash") is None

    # live-apply a bash=2 cap
    em.apply_type_concurrency({"agent": 8, "script": None, "bash": 2})
    assert "bash" in em._type_semaphores
    assert em._type_semaphore("bash") is not None
    # agent still capped, script still unlimited
    assert "agent" in em._type_semaphores
    assert "script" not in em._type_semaphores

    elapsed = _run_five(em)
    assert THROTTLED_MIN <= elapsed < THROTTLED_MAX, (
        f"live-applied type cap bash=2 should throttle to ~1.5s, took {elapsed:.2f}s"
    )

    # live-remove the bash cap again -> back to parallel
    em.apply_type_concurrency({"agent": 8, "script": None, "bash": None})
    assert "bash" not in em._type_semaphores
    assert em._type_semaphore("bash") is None
