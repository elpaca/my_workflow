"""FastAPI application factory."""

from __future__ import annotations

import logging

from fastapi import FastAPI

from .config import Config
from .execution_manager import ExecutionManager
from .log_streamer import LogStreamer
from .settings import UserSettings
from .workflow_manager import WorkflowManager

logger = logging.getLogger(__name__)


def create_app(config: Config | None = None) -> FastAPI:
    """Create and configure the FastAPI application."""
    if config is None:
        config = Config.from_env()
    config.ensure_dirs()

    # Docs/redoc/openapi are disabled: the API surface is fixed by design
    # (see docs/design.md §13) and the refactor targets the concurrency model,
    # not new endpoints.
    app = FastAPI(
        title="MyWorkflow",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    wf_manager = WorkflowManager(config.workflows_dir)
    # User-editable behavioural settings (concurrency caps by stage type, etc.)
    # loaded from <root>/config.json; written with defaults on first run.
    settings = UserSettings.load(config.settings_path)
    exec_manager = ExecutionManager(config, wf_manager, settings)
    log_streamer = LogStreamer(exec_manager)

    # recover persisted executions
    exec_manager.recover()

    app.state.workflow_manager = wf_manager
    app.state.execution_manager = exec_manager
    app.state.log_streamer = log_streamer
    app.state.settings = settings
    app.state.config = config

    # register routes + error handlers
    from .api.routes import register_routes

    register_routes(app)

    logger.info(
        "MyWorkflow server ready (workflows=%s, executions=%s)",
        config.workflows_dir,
        config.executions_dir,
    )
    logger.info(
        "Loaded settings from %s: concurrency.by_type=%s",
        config.settings_path,
        settings.concurrency.by_type,
    )
    return app
