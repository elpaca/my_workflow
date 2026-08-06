"""User-editable runtime settings loaded from ``~/.my_workflow/config.json``.

Unlike :class:`app.config.Config` (immutable, environment-driven paths), these
are user-tunable *behavioural* settings stored as JSON under the runtime root,
so they can be inspected and edited without touching environment variables.

Currently the only setting is per-stage-type concurrency caps
(``concurrency.by_type``): a global limit on how many stages of a given type may
run concurrently across **all** workflows / executions. This complements the
per-stage ``concurrency`` field in ``workflow.yaml`` (keyed by
``(workflow_id, stage_id)``):

- **per-type cap** (this file) -- the *outer* guard protecting a shared
  downstream resource regardless of which workflow produced the request (e.g.
  an LLM endpoint is rate-limited whether the agent stage lives in workflow A
  or workflow B). Default ``agent: 8``; ``script``/``bash`` unlimited.
- **per-stage cap** (workflow.yaml) -- a finer-grained refinement for one
  specific stage.

Both apply additively when set: a stage acquires its per-stage semaphore first
(more specific), then the per-type semaphore (global), so stages queued behind
their local cap do not hold a global slot that sibling agent stages could use.

The file is read once at startup and the semaphores are created eagerly from
it; editing the file takes effect after a server restart (consistent with the
per-stage concurrency model). If the file is missing a default one is written
so the feature is discoverable; if it is malformed we log and fall back to
defaults rather than refusing to start.
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from .models import StageType

logger = logging.getLogger(__name__)

# Default per-type concurrency caps. Only ``agent`` is capped by default (8) to
# protect rate-limited LLM endpoints when batching many executions; ``script``
# and ``bash`` are unlimited (None) since they are typically local CPU/IO bound.
# Keys must match ``StageType``; unknown keys in the user file are warned and
# ignored.
DEFAULT_BY_TYPE: dict[str, int | None] = {"agent": 8, "script": None, "bash": None}

_VALID_TYPES: set[str] = set(StageType.__args__)  # type: ignore[attr-defined]


class ConcurrencySettings(BaseModel):
    """Per-type concurrency configuration."""

    model_config = ConfigDict(extra="forbid")

    by_type: dict[str, int | None] = Field(default_factory=lambda: dict(DEFAULT_BY_TYPE))


class UserSettings(BaseModel):
    """Resolved user settings (merged defaults + user file)."""

    model_config = ConfigDict(extra="forbid")

    concurrency: ConcurrencySettings = Field(default_factory=ConcurrencySettings)

    @classmethod
    def load(cls, path: Path) -> UserSettings:
        """Load settings from ``path``, merging user values over defaults.

        - Missing file: return defaults and write a default file so the feature
          is discoverable/editable.
        - Malformed file: log and return defaults (never crash startup).
        - Unknown stage-type keys / invalid values: warn and ignore them.
        """
        if not path.exists():
            settings = cls()
            settings.save(path)
            logger.info("Wrote default settings to %s", path)
            return settings

        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            logger.exception("Failed to parse %s; using default settings", path)
            return cls()
        if not isinstance(raw, dict):
            logger.warning("%s: top-level must be a JSON object; using defaults", path)
            return cls()

        merged_by_type = dict(DEFAULT_BY_TYPE)
        user_concurrency = raw.get("concurrency")
        if isinstance(user_concurrency, dict):
            user_by_type = user_concurrency.get("by_type")
            if user_by_type is not None:
                if not isinstance(user_by_type, dict):
                    logger.warning("%s: concurrency.by_type must be an object; ignoring", path)
                else:
                    for key, val in user_by_type.items():
                        if key not in _VALID_TYPES:
                            logger.warning(
                                "%s: unknown stage type %r in concurrency.by_type; "
                                "ignored (valid: %s)",
                                path,
                                key,
                                sorted(_VALID_TYPES),
                            )
                            continue
                        if val is None or (
                            isinstance(val, int) and not isinstance(val, bool) and val >= 1
                        ):
                            merged_by_type[key] = val
                        else:
                            logger.warning(
                                "%s: concurrency.by_type[%r]=%r is invalid "
                                "(must be int>=1 or null); ignored",
                                path,
                                key,
                                val,
                            )
        elif user_concurrency is not None:
            logger.warning("%s: concurrency must be an object; ignoring", path)

        return cls(concurrency=ConcurrencySettings(by_type=merged_by_type))

    def save(self, path: Path) -> None:
        """Atomically write settings to ``path`` (JSON, indent=2)."""
        path.parent.mkdir(parents=True, exist_ok=True)
        data = {"concurrency": {"by_type": dict(self.concurrency.by_type)}}
        text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)

    def update_concurrency(
        self, raw_by_type: dict, path: Path
    ) -> dict[str, int | None]:
        """Validate a new ``by_type`` map, apply it in place, and persist to ``path``.

        Used by the ``PUT /api/settings`` route to live-update the per-type
        concurrency caps. Validation mirrors :meth:`load`: unknown stage-type
        keys and invalid values (non-int, <1, bool) are warned and ignored;
        valid values replace the current setting. Returns the resolved
        ``by_type`` (the caller feeds it to
        :meth:`ExecutionManager.apply_type_concurrency` to recreate the
        semaphores without a server restart).
        """
        merged = dict(DEFAULT_BY_TYPE)
        for key, val in (raw_by_type or {}).items():
            if key not in _VALID_TYPES:
                logger.warning(
                    "update_concurrency: unknown stage type %r; ignored "
                    "(valid: %s)",
                    key,
                    sorted(_VALID_TYPES),
                )
                continue
            if val is None or (
                isinstance(val, int) and not isinstance(val, bool) and val >= 1
            ):
                merged[key] = val
            else:
                logger.warning(
                    "update_concurrency: by_type[%r]=%r is invalid "
                    "(must be int>=1 or null); ignored",
                    key,
                    val,
                )
        self.concurrency.by_type = merged
        self.save(path)
        return merged

    def type_limit(self, stage_type: str) -> int | None:
        """Effective concurrency cap for a stage type (None = unlimited)."""
        return self.concurrency.by_type.get(stage_type)
