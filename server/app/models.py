"""Pydantic v2 data models for workflow config and execution state.

These models are the single source of truth for the on-disk ``state.json``
format and the JSON returned by the API.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# ---------------------------------------------------------------------------
# Workflow configuration (parsed from workflow.yaml)
# ---------------------------------------------------------------------------

StageType = Literal["script", "bash", "agent"]


class WorkflowInput(BaseModel):
    """A declared default input key for a workflow (UI convenience only).

    Pre-fills the new-execution form so users don't have to type common input
    keys by hand. Inputs remain free key-value at execution time; this is not
    a schema and is never validated against.
    """

    model_config = ConfigDict(extra="forbid")

    key: str
    value: str | None = None
    description: str | None = None


class WorkflowStage(BaseModel):
    """A single stage in a workflow."""

    model_config = ConfigDict(extra="forbid")

    id: str
    name: str | None = None
    type: StageType
    description: str | None = None

    # type=script
    script: str | None = None
    # type=bash
    run: str | None = None
    # type=agent
    prompt: str | None = None
    engine: str | None = None  # default "pi" resolved later
    model: str | None = None
    thinking: str | None = None

    # Cross-execution concurrency cap for this stage. When many executions run
    # in parallel, at most ``concurrency`` of them may be inside this stage at
    # once (enforced by a shared asyncio.Semaphore keyed by (workflow_id,
    # stage_id)). Used to avoid hammering rate-limited agent APIs when batching
    # tens of executions. None = unlimited.
    concurrency: int | None = Field(default=None, ge=1)


class Workflow(BaseModel):
    """A discovered workflow (folder + workflow.yaml)."""

    model_config = ConfigDict(extra="forbid")

    id: str  # folder name (the authoritative identifier; not settable in yaml)
    name: str  # display name; shown as the primary title in the client
    description: str | None = None
    version: str | None = None
    # Optional Jinja template (${{ }} ) rendered against the execution inputs /
    # context at creation time to produce a human-readable execution display
    # name (stored as ExecutionState.title). Falls back to the execution id when
    # unset or when rendering fails. e.g. '${{ subtitle_path | basename }}'.
    execution_title: str | None = None
    inputs: list[WorkflowInput] = Field(default_factory=list)
    stages: list[WorkflowStage]

    @property
    def stage_ids(self) -> list[str]:
        return [s.id for s in self.stages]


# ---------------------------------------------------------------------------
# Execution state
# ---------------------------------------------------------------------------

StageStatus = Literal["pending", "running", "completed", "failed", "skipped", "cancelled"]
ExecutionStatus = Literal["pending", "running", "completed", "failed", "cancelled"]


class StageState(BaseModel):
    id: str
    name: str
    status: StageStatus = "pending"
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: str | None = None


class ExecutionState(BaseModel):
    id: str
    workflow_id: str  # workflow folder name
    workflow_name: str  # display name snapshot
    inputs: dict[str, str] = Field(default_factory=dict)
    stage_range: list[str] | None = None  # stage id list (contiguous); None = all
    status: ExecutionStatus = "pending"
    current_stage: str | None = None
    stages: list[StageState]
    work_dir: str
    exec_dir: str
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: str | None = None
    title: str | None = None


# ---------------------------------------------------------------------------
# Command log (logs.json)
# ---------------------------------------------------------------------------

class StageCommand(BaseModel):
    """The command / prompt that was actually run for one stage.

    ``command`` is the human-readable display command (the actual argv is
    always subprocess-mangled by the shell, so we keep the display form).
    ``prompt`` is the rendered prompt for agent stages (``None`` otherwise).
    """

    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    type: StageType
    command: str | None = None
    prompt: str | None = None
    status: StageStatus = "pending"
    started_at: datetime | None = None
    finished_at: datetime | None = None


class ExecutionLogs(BaseModel):
    """The ``logs.json`` file written per execution: one record per stage with
    the actual command / prompt that was run, for introspection & replay."""

    model_config = ConfigDict(extra="forbid")

    execution_id: str
    workflow_id: str
    workflow_name: str
    created_at: datetime
    stages: list[StageCommand]
