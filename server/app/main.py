"""FastAPI application factory."""

from __future__ import annotations

import logging

from fastapi import FastAPI

from .config import Config
from .execution_manager import ExecutionManager
from .log_streamer import LogStreamer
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
    exec_manager = ExecutionManager(config, wf_manager)
    log_streamer = LogStreamer(exec_manager)

    # recover persisted executions
    exec_manager.recover()

    app.state.workflow_manager = wf_manager
    app.state.execution_manager = exec_manager
    app.state.log_streamer = log_streamer

    # register routes + error handlers
    from .api.routes import register_routes

    register_routes(app)

    logger.info(
        "MyWorkflow server ready (workflows=%s, executions=%s)",
        config.workflows_dir,
        config.executions_dir,
    )
    return app
