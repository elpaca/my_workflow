"""Workflow discovery & loading.

Each subdirectory of ``workflows_dir`` containing a ``workflow.yaml`` is a
workflow; the folder name is its unique id. Configs are validated strictly
with Pydantic.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

import yaml
from pydantic import ValidationError as PydanticValidationError
from ruamel.yaml import YAML

from .errors import WorkflowConfigError, WorkflowNotFoundError
from .models import Workflow

logger = logging.getLogger(__name__)

# Round-trip YAML used by ``save`` to preserve comments / formatting of the
# hand-written ``workflow.yaml``. Indent matches the style used in samples:
# mappings indented 2, sequence dash at +4 with content at +2 from the dash.
_rt_yaml = YAML()
_rt_yaml.preserve_quotes = True
_rt_yaml.indent(mapping=2, sequence=4, offset=2)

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

    def workflow_dir(self, workflow_id: str) -> Path:
        """Return the absolute workflow folder path. Raises if not found."""
        wf_dir = self._workflow_dir(workflow_id)
        if not wf_dir.exists():
            raise WorkflowNotFoundError(workflow_id)
        return wf_dir

    def save(self, workflow_id: str, data: dict) -> Workflow:
        """Validate ``data`` as a workflow config and write it back to
        ``workflow.yaml``, preserving existing comments via round-trip YAML.

        The folder name remains the authoritative id; any ``id`` in ``data``
        is ignored. Stage identity is matched by ``id``: existing stages are
        updated in place (keeping their comments), and because creating /
        deleting a stage also means creating / deleting its script or prompt
        file, add / remove of stages is out of scope here -- edit the yaml in
        an external editor for that.
        """
        wf_dir = self._workflow_dir(workflow_id)
        if not wf_dir.exists():
            raise WorkflowNotFoundError(workflow_id)
        yaml_path = wf_dir / "workflow.yaml"
        if not yaml_path.exists():
            raise WorkflowNotFoundError(workflow_id)
        wf = self._validate(workflow_id, data)
        # round-trip the original file so comments / ordering survive.
        try:
            with yaml_path.open("r", encoding="utf-8") as f:
                raw = _rt_yaml.load(f)
        except Exception as e:  # ruamel raises its own error type
            raise WorkflowConfigError(workflow_id, "YAML parse error", str(e)) from e
        if not isinstance(raw, dict):
            raise WorkflowConfigError(workflow_id, "top-level must be a mapping")
        _apply_to_rt(raw, wf)
        tmp = yaml_path.with_suffix(".yaml.tmp")
        with tmp.open("w", encoding="utf-8") as f:
            _rt_yaml.dump(raw, f)
        os.replace(tmp, yaml_path)
        return wf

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
        return self._validate(workflow_id, raw)

    def _validate(self, workflow_id: str, raw: dict) -> Workflow:
        """Validate a raw dict into a Workflow (shared by load & save).

        The folder name is always the authoritative identifier; any ``id`` in
        the data is overwritten so folder and id can never disagree.
        """
        raw = dict(raw)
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


# All stage keys that are specific to a stage type; cleared when the type
# changes so stale fields (e.g. a leftover ``script`` after switching to
# ``agent``) don't linger in the yaml.
_TYPE_SPECIFIC_KEYS = ("script", "run", "prompt", "engine", "model", "thinking")


def _set_or_del(mapping, key: str, value) -> None:
    """Set ``key`` to ``value`` on a round-trip mapping, or delete it when
    ``value`` is None so optional fields don't pollute the yaml with empty
    values. End-of-line comments on the key are preserved either way."""
    if value is None or value == "":
        if key in mapping:
            del mapping[key]
    else:
        mapping[key] = value


def _apply_to_rt(raw, wf: Workflow) -> None:
    """Update a round-trip CommentedMap in place with values from ``wf``.

    Top-level scalar fields are updated / added / removed; ``inputs`` is
    rebuilt; ``stages`` are matched by id and each stage's fields updated in
    place (clearing type-specific keys first so a type change doesn't leave
    stale fields). Comments on preserved keys survive.
    """
    raw["name"] = wf.name
    _set_or_del(raw, "description", wf.description)
    _set_or_del(raw, "version", wf.version)
    _set_or_del(raw, "execution_title", wf.execution_title)

    # inputs: rebuild the list (inputs rarely carry comments; rebuilding is
    # simpler than diffing and keeps key/value/description in sync).
    new_inputs = []
    for inp in wf.inputs:
        item = _rt_yaml.map()
        item["key"] = inp.key
        _set_or_del(item, "value", inp.value)
        _set_or_del(item, "description", inp.description)
        new_inputs.append(item)
    raw["inputs"] = new_inputs

    # stages: match by id, update in place to keep their comments.
    rt_stages = raw.get("stages")
    if not isinstance(rt_stages, list):
        raw["stages"] = []
        rt_stages = raw["stages"]
    by_id = {st.id: st for st in wf.stages}
    for rt_st in rt_stages:
        if not isinstance(rt_st, dict):
            continue
        sid = rt_st.get("id")
        st = by_id.get(sid) if isinstance(sid, str) else None
        if st is None:
            continue
        _set_or_del(rt_st, "name", st.name)
        rt_st["type"] = st.type
        _set_or_del(rt_st, "description", st.description)
        # clear all type-specific keys, then set the ones for the current type
        for k in _TYPE_SPECIFIC_KEYS:
            if k in rt_st:
                del rt_st[k]
        match st.type:
            case "script":
                _set_or_del(rt_st, "script", st.script)
            case "bash":
                _set_or_del(rt_st, "run", st.run)
            case "agent":
                _set_or_del(rt_st, "prompt", st.prompt)
                _set_or_del(rt_st, "engine", st.engine or "pi")
                _set_or_del(rt_st, "model", st.model)
                _set_or_del(rt_st, "thinking", st.thinking)
        _set_or_del(rt_st, "concurrency", st.concurrency)
