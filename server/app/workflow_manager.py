"""Workflow discovery & loading.

Each subdirectory of ``workflows_dir`` containing a ``workflow.yaml`` is a
workflow; the folder name is its unique id. Configs are validated strictly
with Pydantic.
"""

from __future__ import annotations

import logging
from pathlib import Path

import yaml
from pydantic import ValidationError as PydanticValidationError

from .errors import WorkflowConfigError, WorkflowNotFoundError
from .models import Workflow

logger = logging.getLogger(__name__)


class WorkflowManager:
    """Discover and load workflows from the workflows directory."""

    def __init__(self, workflows_dir: Path) -> None:
        self.workflows_dir = workflows_dir

    # ------------------------------------------------------------------
    # discovery
    # ------------------------------------------------------------------

    def list_workflows(self) -> list[Workflow]:
        """Return all valid workflows, sorted by id."""
        if not self.workflows_dir.exists():
            return []
        workflows: list[Workflow] = []
        for entry in sorted(self.workflows_dir.iterdir()):
            if not entry.is_dir():
                continue
            if not (entry / "workflow.yaml").exists():
                continue
            try:
                workflows.append(self.load(entry.name))
            except WorkflowConfigError:
                logger.warning("Skipping invalid workflow %r", entry.name, exc_info=True)
        return workflows

    def load(self, workflow_id: str) -> Workflow:
        """Load a single workflow by folder id. Raises if missing/invalid."""
        wf_dir = self._workflow_dir(workflow_id)
        if not wf_dir.exists():
            raise WorkflowNotFoundError(workflow_id)
        yaml_path = wf_dir / "workflow.yaml"
        if not yaml_path.exists():
            raise WorkflowNotFoundError(workflow_id)
        return self._parse(workflow_id, yaml_path)

    # ------------------------------------------------------------------
    # internals
    # ------------------------------------------------------------------

    def _workflow_dir(self, workflow_id: str) -> Path:
        # guard against path traversal
        if "/" in workflow_id or "\\" in workflow_id or workflow_id in ("", ".", ".."):
            raise WorkflowNotFoundError(workflow_id)
        return self.workflows_dir / workflow_id

    def _parse(self, workflow_id: str, yaml_path: Path) -> Workflow:
        try:
            raw = yaml.safe_load(yaml_path.read_text(encoding="utf-8"))
        except yaml.YAMLError as e:
            raise WorkflowConfigError(workflow_id, "YAML parse error", str(e)) from e
        if not isinstance(raw, dict):
            raise WorkflowConfigError(workflow_id, "top-level must be a mapping")
        # `id` is always the folder name (the authoritative identifier); any
        # `id` key in the yaml is ignored so folder and id can never disagree.
        raw["id"] = workflow_id
        # stage engine default
        stages = raw.get("stages") or []
        if not isinstance(stages, list) or not stages:
            raise WorkflowConfigError(workflow_id, "stages must be a non-empty list")
        for st in stages:
            if isinstance(st, dict) and st.get("type") == "agent" and not st.get("engine"):
                st["engine"] = "pi"
        try:
            wf = Workflow.model_validate(raw)
        except PydanticValidationError as e:
            raise WorkflowConfigError(workflow_id, "schema validation failed", e.json()) from e

        # semantic validation
        self._validate_inputs(wf, workflow_id)
        self._validate_stage_fields(wf, workflow_id)
        self._validate_unique_stage_ids(wf, workflow_id)
        return wf

    def _validate_inputs(self, wf: Workflow, workflow_id: str) -> None:
        seen: set[str] = set()
        for inp in wf.inputs:
            if not inp.key or not inp.key.strip():
                raise WorkflowConfigError(workflow_id, "input key must be non-empty")
            if inp.key in seen:
                raise WorkflowConfigError(workflow_id, f"duplicate input key: {inp.key!r}")
            seen.add(inp.key)

    def _validate_stage_fields(self, wf: Workflow, workflow_id: str) -> None:
        for st in wf.stages:
            match st.type:
                case "script":
                    if not st.script:
                        raise WorkflowConfigError(
                            workflow_id, f"stage {st.id!r}: 'script' is required for type script"
                        )
                case "bash":
                    if not st.run:
                        raise WorkflowConfigError(
                            workflow_id, f"stage {st.id!r}: 'run' is required for type bash"
                        )
                case "agent":
                    if not st.prompt:
                        raise WorkflowConfigError(
                            workflow_id, f"stage {st.id!r}: 'prompt' is required for type agent"
                        )

    def _validate_unique_stage_ids(self, wf: Workflow, workflow_id: str) -> None:
        seen: set[str] = set()
        for st in wf.stages:
            if st.id in seen:
                raise WorkflowConfigError(workflow_id, f"duplicate stage id: {st.id!r}")
            seen.add(st.id)
