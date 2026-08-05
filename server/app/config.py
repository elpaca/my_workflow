"""Application configuration via environment variables.

All paths resolve under ``~/.my_workflow`` by default. The server only listens
on ``127.0.0.1`` (local-first principle).
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _default_root() -> Path:
    return Path(os.environ.get("MY_WORKFLOW_HOME", str(Path.home() / ".my_workflow")))


@dataclass(frozen=True)
class Config:
    """Resolved configuration. Immutable snapshot taken at startup."""

    # Runtime root (~/.my_workflow by default). User-editable settings live in
    # ``<root>/config.json`` (see app.settings.UserSettings).
    root: Path
    host: str
    port: int
    workflows_dir: Path
    executions_dir: Path
    logs_dir: Path
    server_log: Path
    # Path to the user settings file (config.json under root).
    settings_path: Path

    @classmethod
    def from_env(cls) -> Config:
        root = _default_root()
        host = os.environ.get("MY_WORKFLOW_HOST", "127.0.0.1")
        port = int(os.environ.get("MY_WORKFLOW_PORT", "8765"))
        workflows_dir = Path(os.environ.get("MY_WORKFLOW_WORKFLOWS_DIR", str(root / "workflows")))
        executions_dir = Path(
            os.environ.get("MY_WORKFLOW_EXECUTIONS_DIR", str(root / "executions"))
        )
        logs_dir = Path(os.environ.get("MY_WORKFLOW_LOGS_DIR", str(root / "logs")))
        return cls(
            root=root,
            host=host,
            port=port,
            workflows_dir=workflows_dir,
            executions_dir=executions_dir,
            logs_dir=logs_dir,
            server_log=logs_dir / "server.log",
            settings_path=root / "config.json",
        )

    def ensure_dirs(self) -> None:
        """Create runtime directories if missing."""
        for d in (self.workflows_dir, self.executions_dir, self.logs_dir):
            d.mkdir(parents=True, exist_ok=True)
