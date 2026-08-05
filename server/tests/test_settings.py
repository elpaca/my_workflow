"""Tests for ``app.settings.UserSettings`` (config.json loading)."""

from __future__ import annotations

import json
import logging
from pathlib import Path

from app.settings import DEFAULT_BY_TYPE, UserSettings


def test_defaults(tmp_path: Path) -> None:
    """A missing config file yields defaults and is written to disk."""
    path = tmp_path / "config.json"
    assert not path.exists()
    settings = UserSettings.load(path)
    # defaults: agent capped at 8, script/bash unlimited
    assert settings.concurrency.by_type == {"agent": 8, "script": None, "bash": None}
    # the default file is written so the feature is discoverable/editable
    assert path.exists()
    on_disk = json.loads(path.read_text(encoding="utf-8"))
    assert on_disk == {"concurrency": {"by_type": {"agent": 8, "script": None, "bash": None}}}


def test_user_override(tmp_path: Path) -> None:
    """User values override defaults; unspecified types keep their default."""
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps({"concurrency": {"by_type": {"agent": 3, "script": 2}}}),
        encoding="utf-8",
    )
    settings = UserSettings.load(path)
    assert settings.concurrency.by_type == {"agent": 3, "script": 2, "bash": None}


def test_malformed_falls_back_to_defaults(tmp_path: Path, caplog) -> None:
    """A malformed file never crashes startup; defaults are used instead."""
    path = tmp_path / "config.json"
    path.write_text("{not valid json", encoding="utf-8")
    with caplog.at_level(logging.ERROR):
        settings = UserSettings.load(path)
    assert settings.concurrency.by_type == DEFAULT_BY_TYPE


def test_invalid_values_and_unknown_types_ignored(tmp_path: Path, caplog) -> None:
    """Invalid values (0/negative/bool) and unknown type keys are skipped."""
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps(
            {"concurrency": {"by_type": {"agent": 0, "custom": 5, "script": 4, "bash": True}}}
        ),
        encoding="utf-8",
    )
    with caplog.at_level(logging.WARNING):
        settings = UserSettings.load(path)
    # agent:0 invalid -> keeps default 8; custom unknown -> ignored;
    # script:4 valid -> 4; bash:True (bool) invalid -> keeps default None
    assert settings.concurrency.by_type == {"agent": 8, "script": 4, "bash": None}


def test_type_limit_helper() -> None:
    settings = UserSettings()
    assert settings.type_limit("agent") == 8
    assert settings.type_limit("script") is None
    assert settings.type_limit("bash") is None


def test_save_roundtrip(tmp_path: Path) -> None:
    """save() writes atomically and the file reloads to the same settings."""
    path = tmp_path / "sub" / "config.json"
    settings = UserSettings()
    settings.save(path)
    reloaded = UserSettings.load(path)
    assert reloaded.concurrency.by_type == settings.concurrency.by_type
