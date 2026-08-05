"""``context.json`` shared-dict read/write + Jinja2 template rendering.

The shared dict lives at ``executions/{id}/work/context.json``. Because a
stage's cwd *is* ``work/``, scripts can simply ``open("context.json")``.

Template rendering uses GitHub-Actions-style ``${{ var }}`` delimiters to avoid
collisions with markdown/JSON braces. ``StrictUndefined`` turns any missing
variable into a hard error (reliability over silent empties).
"""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path

import jinja2

from .errors import ContextRenderError


class ContextManager:
    """Read/write ``context.json`` and render ``${{ }}`` templates against it."""

    def __init__(self, work_dir: Path) -> None:
        self.work_dir = work_dir
        self.path = work_dir / "context.json"
        self._env = jinja2.Environment(
            variable_start_string="${{",
            variable_end_string="}}",
            undefined=jinja2.StrictUndefined,
            autoescape=False,
            keep_trailing_newline=True,
        )
        self._env.filters["quote"] = lambda v: shlex.quote(str(v))
        # basename: take the filename portion of a path (handy for building
        # human-readable execution titles from path inputs, e.g.
        # ${{ subtitle_path | basename }}).
        self._env.filters["basename"] = lambda v: os.path.basename(str(v))
        # stem: filename without its last extension (basename + drop suffix), e.g.
        # ${{ subtitle_path | stem }} -> "video1" for "/path/to/video1.json".
        self._env.filters["stem"] = lambda v: os.path.splitext(os.path.basename(str(v)))[0]

    # ------------------------------------------------------------------
    # read / write
    # ------------------------------------------------------------------

    def read(self) -> dict[str, object]:
        """Return the current context dict (empty dict if missing)."""
        if not self.path.exists():
            return {}
        with self.path.open("r", encoding="utf-8") as f:
            return json.load(f)

    def write(self, data: dict[str, object]) -> None:
        """Atomically write the full context dict."""
        self.work_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, self.path)

    def update(self, **kwargs: object) -> dict[str, object]:
        """Read-modify-write: merge kwargs into the context, return the result."""
        data = self.read()
        data.update(kwargs)
        self.write(data)
        return data

    # ------------------------------------------------------------------
    # rendering
    # ------------------------------------------------------------------

    def render(self, template_str: str, stage_id: str) -> str:
        """Render a ``${{ }}`` template against the current context.

        Raises ``ContextRenderError`` on missing variables.
        """
        ctx = self.read()
        try:
            tmpl = self._env.from_string(template_str)
            return tmpl.render(**ctx)
        except jinja2.UndefinedError as e:
            raise ContextRenderError(stage_id, f"missing variable: {e}") from e
        except jinja2.TemplateSyntaxError as e:
            raise ContextRenderError(stage_id, f"template syntax error: {e}") from e

    def render_file(self, file_path: Path, stage_id: str) -> str:
        """Read a file and render it. Raises if the file is missing."""
        if not file_path.exists():
            raise ContextRenderError(stage_id, f"prompt file not found: {file_path}")
        return self.render(file_path.read_text(encoding="utf-8"), stage_id)
