"""Server entry point: ``python -m app`` -> uvicorn ASGI server.

Usage::

    uv run --project server python -m app
"""

from __future__ import annotations

import logging

import uvicorn

from .config import Config
from .logging_config import build_log_config, configure_logging
from .main import create_app

logger = logging.getLogger(__name__)


def main() -> None:
    config = Config.from_env()
    # Configure logging immediately so startup messages use our handlers;
    # the same config is passed to uvicorn below so it does not override them.
    configure_logging(config.server_log)
    logger.info("Starting MyWorkflow server on %s:%s", config.host, config.port)
    app = create_app(config)
    try:
        uvicorn.run(
            app,
            host=config.host,
            port=config.port,
            log_config=build_log_config(config.server_log),
            access_log=False,
        )
    except KeyboardInterrupt:
        logger.info("Server interrupted, shutting down")


if __name__ == "__main__":
    main()
