#!/usr/bin/env python3
"""extract_text.py — 字幕提取阶段脚本。

在工作流中执行，cwd 即 work/。步骤：
1. 读取 work/context.json，取 subtitle_path。
2. 解析字幕（.json 的 B站 body 数组 / .ass 的 Dialogue 行 / .srt 时间码块）。
3. 输出 extracted.txt（每句一行）。
4. up_name 取输入参数（空则兜底"未知UP主"）；title 从同名 .meta.json /
   字幕内元数据 / 文件名推导。
5. 原子写更新 context.json，追加 up_name、title、paths。
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

BASE_DIR = Path.home() / "video_summaries"


def main() -> int:
    ctx = _read_context()

    subtitle_path = ctx.get("subtitle_path")
    if not subtitle_path:
        print("ERROR: context.json 缺少 subtitle_path", file=sys.stderr)
        return 2
    sub_file = Path(subtitle_path).expanduser()
    if not sub_file.is_file():
        print(f"ERROR: 字幕文件不存在: {sub_file}", file=sys.stderr)
        return 2

    # 1. 解析字幕 -> 文本行
    text_lines = _parse_subtitle(sub_file)
    extracted_path = Path("extracted.txt")
    extracted_path.write_text("\n".join(text_lines) + "\n", encoding="utf-8")
    print(f"提取纯文本 {len(text_lines)} 行 -> {extracted_path}")

    # 2. up_name / publish_date 取输入参数（空则兜底）；title 从字幕/文件名推导
    up_name = _resolve_up_name(ctx)
    publish_date = _resolve_publish_date(ctx)
    title = _derive_title(sub_file)

    # 3. 计算产物路径
    safe_up = _sanitize(up_name)
    safe_title = _sanitize(title)
    paths = {
        "extracted": str(extracted_path.resolve()),
        "raw": str(BASE_DIR / "raw" / safe_up / f"{safe_title}.md"),
        "summary": str(BASE_DIR / "summary" / safe_up / f"{safe_title}.md"),
        "abstract": str(BASE_DIR / "abstract" / safe_up / f"{safe_title}.md"),
    }

    # 4. 更新 context.json（原子写）
    ctx["up_name"] = up_name
    ctx["publish_date"] = publish_date
    ctx["title"] = title
    ctx["paths"] = paths
    _write_context(ctx)
    print(f"up_name={up_name!r} publish_date={publish_date!r} title={title!r}")
    print(f"paths={json.dumps(paths, ensure_ascii=False)}")
    return 0


# ---------------------------------------------------------------------------
# 字幕解析
# ---------------------------------------------------------------------------

def _parse_subtitle(sub_file: Path) -> list[str]:
    ext = sub_file.suffix.lower()
    if ext == ".json":
        return _parse_json(sub_file)
    if ext == ".ass":
        return _parse_ass(sub_file)
    if ext == ".srt":
        return _parse_srt(sub_file)
    # 兜底：按行读
    print(f"WARNING: 未知字幕格式 {ext}，按纯文本读取", file=sys.stderr)
    return [
        ln.strip()
        for ln in sub_file.read_text(encoding="utf-8", errors="replace").splitlines()
        if ln.strip()
    ]


def _parse_json(sub_file: Path) -> list[str]:
    data = json.loads(sub_file.read_text(encoding="utf-8"))
    # B站字幕：顶层 body 数组，每项 {from, to, content}
    body = data.get("body") if isinstance(data, dict) else data
    if not isinstance(body, list):
        print("WARNING: json 字幕结构异常，尝试从顶层解析", file=sys.stderr)
        return []
    lines: list[str] = []
    for item in body:
        if isinstance(item, dict):
            content = item.get("content") or item.get("text") or ""
        else:
            content = str(item)
        content = content.strip()
        if content:
            lines.append(content)
    return lines


_ASS_OVERRIDE = re.compile(r"\{[^}]*\}")
_ASS_NEWLINE = re.compile(r"\\[Nn]")


def _parse_ass(sub_file: Path) -> list[str]:
    lines: list[str] = []
    text_idx = -1
    in_events = False
    for raw in sub_file.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = raw.strip()
        low = stripped.lower()
        if low.startswith("["):
            in_events = low.startswith("[events]")
            continue
        if not in_events:
            continue
        if low.startswith("format:"):
            fields = [f.strip().lower() for f in stripped[len("format:"):].split(",")]
            if "text" in fields:
                text_idx = fields.index("text")
            continue
        if low.startswith("dialogue:") and text_idx >= 0:
            # 去掉 "Dialogue:" 前缀后按逗号分割到 text 字段（text 可能含逗号，所以取剩余）
            rest = stripped[len("dialogue:"):]
            parts = rest.split(",", text_idx)
            if len(parts) <= text_idx:
                continue
            text = parts[text_idx]
            text = _ASS_OVERRIDE.sub("", text)       # 去 {\...} 样式标记
            text = _ASS_NEWLINE.sub(" ", text)        # \N \n -> 空格
            text = text.strip()
            if text:
                lines.append(text)
    return lines


_SRT_TIMECODE = re.compile(
    r"^\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}"
)
_HTML_TAG = re.compile(r"<[^>]+>")


def _parse_srt(sub_file: Path) -> list[str]:
    """解析 .srt 字幕。

    按时间码块切分：每条字幕 = 序号(可忽略) + 时间码行 + 一到多行文本；
    相邻字幕间以空行分隔，也兼容无空行的非标文件（遇新时间码即切块）。
    文本行去 HTML 标签（<i>、<font> 等），块内多行以空格合并为一句。
    """
    lines: list[str] = []
    raw_lines = sub_file.read_text(
        encoding="utf-8-sig", errors="replace"
    ).splitlines()
    buf: list[str] = []
    in_block = False
    for i, raw in enumerate(raw_lines):
        stripped = raw.strip()
        if not stripped:
            _flush_srt_block(buf, lines)
            buf = []
            in_block = False
            continue
        if _SRT_TIMECODE.match(stripped):
            # 新时间码：结束前一块
            _flush_srt_block(buf, lines)
            buf = []
            in_block = True
            continue
        if in_block:
            # 兼容无空行分隔的非标文件：纯数字序号后紧跟时间码 -> 新块开始
            nxt = raw_lines[i + 1].strip() if i + 1 < len(raw_lines) else ""
            if stripped.isdigit() and _SRT_TIMECODE.match(nxt):
                _flush_srt_block(buf, lines)
                buf = []
                in_block = False
                continue
            buf.append(stripped)
    _flush_srt_block(buf, lines)
    return lines


def _flush_srt_block(buf: list[str], out: list[str]) -> None:
    if not buf:
        return
    text = _HTML_TAG.sub("", " ".join(buf)).strip()
    if text:
        out.append(text)


# ---------------------------------------------------------------------------
# 元数据推导
# ---------------------------------------------------------------------------

def _resolve_up_name(ctx: dict[str, object]) -> str:
    """up_name 完全取输入参数；为空则兜底"未知UP主"。

    不再从字幕文件/文件名推导 up_name（字幕路径里确实推导不出来）。
    """
    raw = ctx.get("up_name")
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    return "未知UP主"


def _resolve_publish_date(ctx: dict[str, object]) -> str:
    """publish_date 取输入参数；为空则兜底"未知"。

    投稿时间无法从字幕文件推导，需显式传入；用于写入产物 md 元信息，
    供用户参考视频新旧。
    """
    raw = ctx.get("publish_date")
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    return "未知"


def _derive_title(sub_file: Path) -> str:
    # 1. 同名 .meta.json
    title = _load_meta(sub_file).get("title")

    # 2. 字幕内元数据（json header）
    if not title and sub_file.suffix.lower() == ".json":
        _, title = _metadata_from_json(sub_file)

    # 3. 文件名兜底：尝试 "UP主 - 标题" 或 "标题"
    if not title:
        _, title = _metadata_from_filename(sub_file.stem)

    return title or sub_file.stem


def _load_meta(sub_file: Path) -> dict[str, str]:
    meta_path = sub_file.with_suffix("").with_suffix(".meta.json")
    # sub.json -> sub.meta.json
    candidate = sub_file.parent / f"{sub_file.stem}.meta.json"
    for p in (candidate, meta_path):
        if p.is_file():
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return {k: str(v) for k, v in data.items()}
            except Exception:
                pass
    return {}


def _metadata_from_json(sub_file: Path) -> tuple[str | None, str | None]:
    try:
        data = json.loads(sub_file.read_text(encoding="utf-8"))
    except Exception:
        return None, None
    if not isinstance(data, dict):
        return None, None
    header = data.get("header") if isinstance(data.get("header"), dict) else {}
    title = header.get("title") or data.get("title")
    up_name = header.get("up_name") or data.get("up_name") or header.get("author")
    return up_name, title


def _metadata_from_filename(stem: str) -> tuple[str | None, str | None]:
    # 形如 "UP主 - 标题" 或 "UP主_标题"
    for sep in (" - ", "_", "-"):
        if sep in stem:
            parts = stem.split(sep, 1)
            if len(parts) == 2 and parts[0].strip() and parts[1].strip():
                return parts[0].strip(), parts[1].strip()
    return None, stem


# ---------------------------------------------------------------------------
# 工具
# ---------------------------------------------------------------------------

_ILLEGAL = re.compile(r'[\\/:*?"<>|\n\r\t]')


def _sanitize(name: str) -> str:
    name = _ILLEGAL.sub("_", name).strip().strip(".")
    return name or "untitled"


def _read_context() -> dict[str, object]:
    p = Path("context.json")
    if not p.exists():
        return {}
    return json.loads(p.read_text(encoding="utf-8"))


def _write_context(ctx: dict[str, object]) -> None:
    p = Path("context.json")
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(ctx, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


if __name__ == "__main__":
    raise SystemExit(main())
