"""Custom exception hierarchy and HTTP status mapping.

Each domain error carries enough context for a meaningful HTTP response. The
Flask error handlers (see ``api/routes.py``) translate these into JSON bodies
and log full tracebacks.
"""

from __future__ import annotations


class MyWorkflowError(Exception):
    """Base class for all MyWorkflow domain errors."""

    #: HTTP status code associated with the error.
    status_code: int = 500
    #: Stable error code string returned to the client.
    code: str = "error"

    def __init__(self, message: str = "", *args: object) -> None:
        super().__init__(message, *args)
        self.message = message or self.__class__.__name__

    def to_dict(self) -> dict[str, object]:
        """Serialize into the JSON error body."""
        return {"error": self.code, "message": self.message}


class WorkflowNotFoundError(MyWorkflowError):
    status_code = 404
    code = "workflow_not_found"

    def __init__(self, workflow_id: str) -> None:
        super().__init__(f"Workflow not found: {workflow_id}")
        self.workflow_id = workflow_id


class WorkflowConfigError(MyWorkflowError):
    status_code = 422
    code = "workflow_config_error"

    def __init__(self, workflow_id: str, message: str, detail: str | None = None) -> None:
        super().__init__(f"Workflow config error in {workflow_id!r}: {message}")
        self.workflow_id = workflow_id
        self.detail = detail

    def to_dict(self) -> dict[str, object]:
        return {"error": self.code, "message": self.message, "detail": self.detail}


class ExecutionNotFoundError(MyWorkflowError):
    status_code = 404
    code = "execution_not_found"

    def __init__(self, execution_id: str) -> None:
        super().__init__(f"Execution not found: {execution_id}")
        self.execution_id = execution_id


class ExecutionStateError(MyWorkflowError):
    status_code = 409
    code = "execution_state_error"


class StageExecutionError(MyWorkflowError):
    status_code = 500
    code = "stage_execution_error"

    def __init__(
        self, stage_id: str, returncode: int, tail: str, message: str | None = None
    ) -> None:
        # message 可覆盖默认的 "failed with exit code" 文案（例如进程根本
        # 没能启动时，退出码毫无信息量）。
        default = f"Stage {stage_id!r} failed with exit code {returncode}"
        super().__init__(message if message is not None else default)
        self.stage_id = stage_id
        self.returncode = returncode
        self.tail = tail

    def to_dict(self) -> dict[str, object]:
        return {
            "error": self.code,
            "message": self.message,
            "stage_id": self.stage_id,
            "returncode": self.returncode,
        }


class StageCancelled(MyWorkflowError):
    code = "stage_cancelled"

    def __init__(self, stage_id: str) -> None:
        super().__init__(f"Stage {stage_id!r} cancelled")
        self.stage_id = stage_id


class ContextRenderError(MyWorkflowError):
    status_code = 422
    code = "context_render_error"

    def __init__(self, stage_id: str, message: str) -> None:
        super().__init__(f"Context render error in stage {stage_id!r}: {message}")
        self.stage_id = stage_id

    def to_dict(self) -> dict[str, object]:
        return {
            "error": self.code,
            "message": self.message,
            "stage_id": self.stage_id,
        }


class ValidationError(MyWorkflowError):
    status_code = 422
    code = "validation_error"
