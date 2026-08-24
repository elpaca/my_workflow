#!/usr/bin/env bash
#
# build-macos-app.sh - 一键打包 macOS 应用（MyWorkflow.app -> dmg）
#
# 用法：
#   scripts/build-macos-app.sh              # 完整打包
#   SKIP_SERVER_DIST=1 scripts/...sh        # 跳过 server-dist 组装（调试迭代打包流程用）
#
# 产物：client/release/MyWorkflow-<version>-arm64.dmg
#       （及未打包的 client/release/mac-arm64/MyWorkflow.app，可直接 open 测试）
#
# 流程：
#   1. 构建 bilibili-sdk（client 主进程依赖，file: 协议链接进 node_modules）
#   2. 组装 server-dist：uv 管理的 CPython 3.12（python-build-standalone，
#      可重定位）+ 依赖（uv pip install --target，wheels 自身可重定位）+ 服务端源码
#   3. 修复 node_modules 中的 file: 符号链接为实体拷贝（asar 打包兼容），
#      打包结束自动恢复符号链接
#   4. 构建渲染层（vite）+ 生成图标
#   5. electron-builder 打 dmg
#
# 说明：
#   - 打包后的 app 自带 Python 服务端，用户无需安装 uv/Python；
#     stage 子进程经登录 shell（$SHELL -l -i -c）启动，只要 uv/pi 在用户
#     终端 PATH 里（~/.zshrc 等 shell 初始化文件加载后）即可找到。
#   - 未做代码签名/公证：本机构建可直接运行；分发他人时接收方需执行
#     `xattr -cr /Applications/MyWorkflow.app` 去掉隔离属性后才能启动。
#
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_DIR="$ROOT/server"
CLIENT_DIR="$ROOT/client"
SDK_DIR="$ROOT/bilibili-sdk"
DIST="$CLIENT_DIR/server-dist"

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$1"; }

step "[1/5] 构建 bilibili-sdk"
(cd "$SDK_DIR" && npm run build)

if [[ "${SKIP_SERVER_DIST:-0}" == "1" ]]; then
  step "[2/5] 跳过 server-dist 组装（SKIP_SERVER_DIST=1）"
else
  step "[2/5] 组装 server-dist（Python 运行时 + 依赖 + 源码）"
  # 确保有 uv 管理的 CPython 3.12（python-build-standalone 发行版，可整体搬移）
  uv python install 3.12
  # uv python find 返回解释器路径（<安装目录>/bin/python3.12），且安装目录
  # 本身可能是 uv 维护的符号链接（cpython-3.12 -> cpython-3.12.x）；
  # 上溯两级并用 pwd -P 解析为真实目录，避免 cp -R 拷出符号链接。
  INTERP="$(uv python find 3.12 --python-preference only-managed)"
  PBS="$(cd "$(dirname "$(dirname "$INTERP")")" && pwd -P)"
  echo "    使用 Python: $PBS"
  rm -rf "$DIST"
  mkdir -p "$DIST"
  # 1) Python 运行时（rpath 为 @executable_path/../lib，拷贝后即可用）
  cp -R "$PBS" "$DIST/python"
  # 2) 服务端依赖：从 uv.lock 导出（锁定版本），以 --target 安装到独立目录，
  #    运行时经 PYTHONPATH 注入（服务端派生子进程时会剥离，不污染工作流环境）
  (cd "$SERVER_DIR" && uv export --frozen --no-dev --no-emit-project -o "$DIST/requirements.txt")
  uv pip install --python "$DIST/python/bin/python3.12" --target "$DIST/site-packages" \
    -r "$DIST/requirements.txt"
  rm "$DIST/requirements.txt"
  # 3) 服务端源码（`python -m app` 以 server-dist 为 cwd 直接运行）
  cp -R "$SERVER_DIR/app" "$DIST/app"
  find "$DIST/app" -name "__pycache__" -type d -prune -exec rm -rf {} +
  cp "$SERVER_DIR/pyproject.toml" "$DIST/"
  echo "    server-dist 组装完成: $(du -sh "$DIST" | cut -f1)"
fi

step "[3/5] 修复 node_modules 符号链接（asar 打包兼容）"
# node_modules/@myworkflow/bilibili-sdk 是指向 ../../../bilibili-sdk 的符号链接，
# electron-builder 对 asar 内符号链接依赖的处理不可靠；打包期间替换为实体拷贝。
BILI_DST="$CLIENT_DIR/node_modules/@myworkflow/bilibili-sdk"
restore_sdk_link() {
  if [[ -e "$BILI_DST" && ! -L "$BILI_DST" ]]; then
    rm -rf "$BILI_DST"
    ln -s "../../../bilibili-sdk" "$BILI_DST"
  fi
}
trap restore_sdk_link EXIT
rm -rf "$BILI_DST"
mkdir -p "$(dirname "$BILI_DST")"
cp -R "$SDK_DIR" "$BILI_DST"
rm -rf "$BILI_DST/node_modules" "$BILI_DST/src" "$BILI_DST/tsconfig.json" "$BILI_DST/package-lock.json"

step "[4/5] 构建渲染层 + 生成图标"
(cd "$CLIENT_DIR" && npm run build && node scripts/gen-icons.mjs)

step "[5/5] electron-builder 打包"
(cd "$CLIENT_DIR" && npx electron-builder --mac)

echo
echo "完成。产物位于 $CLIENT_DIR/release/"
