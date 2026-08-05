#!/usr/bin/env bash
# install.sh - 安装/更新 MyWorkflow
#
# 功能：
#   1. 将 samples/workflows/ 下的示例工作流拷贝到 ~/.my_workflow/workflows/
#      （已存在的同名工作流会被覆盖，以便更新示例）
#   2. 安装服务端 launchd agent（开机自启/常驻），可选
#
# 用法：
#   scripts/install.sh              # 拷贝示例工作流
#   scripts/install.sh --launch     # 同时安装 launchd agent
#   scripts/install.sh --uninstall-launch  # 卸载 launchd agent
#
# 服务端独立启动：cd server && uv run python -m app

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKFLOWS_DIR="${MY_WORKFLOW_WORKFLOWS_DIR:-$HOME/.my_workflow/workflows}"
LAUNCH_LABEL="works.earendil.my-workflow.server"
LAUNCH_PLIST="$HOME/Library/LaunchAgents/${LAUNCH_LABEL}.plist"

# ---------------------------------------------------------------------------
# 示例工作流
# ---------------------------------------------------------------------------

install_samples() {
    local src="$REPO_ROOT/samples/workflows"
    if [ ! -d "$src" ]; then
        echo "✗ 示例工作流目录不存在: $src" >&2
        exit 1
    fi
    mkdir -p "$WORKFLOWS_DIR"
    echo "→ 拷贝示例工作流到 $WORKFLOWS_DIR"
    for wf in "$src"/*/; do
        [ -d "$wf" ] || continue
        local name
        name="$(basename "$wf")"
        local dest="$WORKFLOWS_DIR/$name"
        echo "  · $name"
        rm -rf "$dest"
        cp -R "$wf" "$dest"
    done
    echo "✓ 示例工作流已安装"
}

# ---------------------------------------------------------------------------
# launchd agent
# ---------------------------------------------------------------------------

install_launch() {
    if [ "$(uname)" != "Darwin" ]; then
        echo "✗ launchd 仅支持 macOS" >&2
        exit 1
    fi
    local server_dir="$REPO_ROOT/server"
    local uv_bin
    uv_bin="$(command -v uv || true)"
    if [ -z "$uv_bin" ]; then
        echo "✗ 未找到 uv，请先安装 uv" >&2
        exit 1
    fi

    mkdir -p "$(dirname "$LAUNCH_PLIST")"
    cat > "$LAUNCH_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${LAUNCH_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${uv_bin}</string>
        <string>run</string>
        <string>--project</string>
        <string>${server_dir}</string>
        <string>python</string>
        <string>-m</string>
        <string>app</string>
    </array>
    <key>WorkingDirectory</key>
    <string>${server_dir}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>StandardOutPath</key>
    <string>$HOME/.my_workflow/logs/launchd.out.log</string>
    <key>StandardErrorPath</key>
    <string>$HOME/.my_workflow/logs/launchd.err.log</string>
</dict>
</plist>
EOF
    echo "→ 安装 launchd agent: $LAUNCH_PLIST"
    launchctl unload "$LAUNCH_PLIST" 2>/dev/null || true
    launchctl load "$LAUNCH_PLIST"
    echo "✓ launchd agent 已安装并加载（开机自启，异常退出自动重启）"
    echo "  日志: ~/.my_workflow/logs/launchd.{out,err}.log"
    echo "  管理: launchctl list | grep ${LAUNCH_LABEL}"
}

uninstall_launch() {
    if [ -f "$LAUNCH_PLIST" ]; then
        echo "→ 卸载 launchd agent"
        launchctl unload "$LAUNCH_PLIST" 2>/dev/null || true
        rm -f "$LAUNCH_PLIST"
        echo "✓ launchd agent 已卸载"
    else
        echo "· launchd agent 未安装，跳过"
    fi
}

# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------

case "${1:-}" in
    --launch)
        install_samples
        install_launch
        ;;
    --uninstall-launch)
        uninstall_launch
        ;;
    --help|-h)
        sed -n '2,16p' "$0"
        ;;
    ""|*)
        install_samples
        ;;
esac
