"""``_login_shell_cmd``（登录 shell 包装 stage 命令）的测试。

背景：GUI App / launchd 拉起的服务端只有最小 PATH，stage 直接 spawn 会
FileNotFoundError；经 ``$SHELL -l -i -c`` 运行可获得与终端一致的环境。
"""

from __future__ import annotations

import os
import shlex

from app.execution_manager import ExecutionManager


def test_wraps_with_login_shell_flags() -> None:
    """命令被包进 $SHELL -l -i -c，原命令经 shlex.join 转为单个字符串。"""
    cmd = ["uv", "run", "--project", "/path with space", "--", "python", "x.py"]
    wrapped = ExecutionManager._login_shell_cmd(cmd)
    assert wrapped[0] == (os.environ.get("SHELL") or "/bin/zsh")
    assert wrapped[1:4] == ["-l", "-i", "-c"]
    # 引号正确转义，登录 shell 解析后应还原为原参数
    assert wrapped[4] == "uv run --project '/path with space' -- python x.py"
    assert shlex.split(wrapped[4]) == cmd


def test_shell_fallback_to_zsh(monkeypatch) -> None:
    """SHELL 未设置时回退 /bin/zsh。"""
    monkeypatch.delenv("SHELL", raising=False)
    wrapped = ExecutionManager._login_shell_cmd(["true"])
    assert wrapped[0] == "/bin/zsh"
    assert wrapped[1:4] == ["-l", "-i", "-c"]
