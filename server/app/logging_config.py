"""Logging configuration: console (INFO+) + rotating file (DEBUG+).

Any exception logged via ``logger.exception(...)`` carries the full traceback.
The format includes the **task name** (``%(taskName)s``) instead of the thread
name: in the asyncio single-event-loop model everything runs on one thread, so
the task name (e.g. ``exec-<id>`` for execution tasks) is the useful
concurrency identifier. A ``TaskNameFilter`` injects ``record.taskName`` from
``asyncio.current_task()``.
"""

from __future__ import annotations

import asyncio
import logging
import logging.config
from pathlib import Path

LOG_FORMAT = (
    "%(asctime)s | %(levelname)-8s | %(taskName)s | "
    "%(name)s | %(funcName)s:%(lineno)d | %(message)s"
)
CONSOLE_FORMAT = "%(asctime)s | %(levelname)-8s | %(taskName)s | %(message)s"


class TaskNameFilter(logging.Filter):
    """Inject ``record.taskName`` from the current asyncio task.

    Execution tasks are named ``exec-<id>``; outside a running loop (e.g. at
    startup) the name defaults to ``main``.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            task = asyncio.current_task()
        except RuntimeError:
            task = None
        record.taskName = task.get_name() if task is not None else "main"
        return True


def build_log_config(log_file: Path) -> dict:
    """Build a ``dictConfig``-compatible logging configuration.

    Returned as a dict so it can be passed to both ``logging.config.dictConfig``
    (via :func:`configure_logging`) and ``uvicorn.run(log_config=...)`` (so
    uvicorn does not override our handlers with its defaults).
    """
    return {
        "version": 1,
        "disable_existing_loggers": False,
        "filters": {
            "taskname": {"()": TaskNameFilter},
        },
        "formatters": {
            "detailed": {"format": LOG_FORMAT},
            "console": {"format": CONSOLE_FORMAT},
        },
        "handlers": {
            "console": {
                "class": "logging.StreamHandler",
                "level": "INFO",
                "formatter": "console",
                "filters": ["taskname"],
                "stream": "ext://sys.stderr",
            },
            "file": {
                "class": "logging.handlers.RotatingFileHandler",
                "level": "DEBUG",
                "formatter": "detailed",
                "filters": ["taskname"],
                "filename": str(log_file),
                "maxBytes": 10 * 1024 * 1024,
                "backupCount": 5,
                "encoding": "utf-8",
            },
        },
        "root": {
            "level": "DEBUG",
            "handlers": ["console", "file"],
        },
    }


def configure_logging(log_file: Path) -> None:
    """Configure root logger with console + rotating file handlers."""
    log_file.parent.mkdir(parents=True, exist_ok=True)
    logging.config.dictConfig(build_log_config(log_file))
