#!/bin/bash
set -e

# 获取脚本所在目录，并切换到项目根目录
cd "$(dirname "$0")/.."

DEPLOYMENT_ID="zerone-cloud"
APP_OVERRIDE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --deployment)
      [[ $# -ge 2 ]] || { echo 'Error: --deployment requires a value' >&2; exit 1; }
      DEPLOYMENT_ID="$2"
      shift 2
      ;;
    *)
      [[ -z "$APP_OVERRIDE" ]] || { echo 'Error: app path may only be provided once' >&2; exit 1; }
      APP_OVERRIDE="$1"
      shift
      ;;
  esac
done

if [[ ! "$DEPLOYMENT_ID" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]]; then
  echo "Error: Invalid deployment ID: $DEPLOYMENT_ID" >&2
  exit 1
fi

# 优先从环境变量获取，次选第一个可用的 Developer ID Application 证书
IDENTITY="${APPLE_SIGNING_IDENTITY}"
if [ -z "$IDENTITY" ]; then
  IDENTITY=$(security find-identity -v -p codesigning | grep "Developer ID Application" | head -n 1 | sed -n 's/.*"\(.*\)".*/\1/p')
fi

# 如果还是没找到，报错退出
if [ -z "$IDENTITY" ]; then
  echo "Error: No 'Developer ID Application' identity found. Please specify APPLE_SIGNING_IDENTITY."
  exit 1
fi

# 定义带重试机制的签名函数
safe_codesign() {
  local max_retries=3
  local count=0

  while [ $count -le $max_retries ]; do
    # 捕获 stdout 和 stderr 以便检查错误类型
    local output
    output=$(codesign "$@" 2>&1)
    local exit_code=$?

    # 打印输出以便用户查看
    echo "$output"

    if [ $exit_code -eq 0 ]; then
      return 0
    fi

    # 检查是否是由于时间戳服务不可用导致的错误
    if [[ "$output" == *"timestamp"* || "$output" == *"service is not available"* || "$output" == *"timed out"* ]]; then
      if [ $count -lt $max_retries ]; then
        count=$((count + 1))
        echo "[safe_codesign] Timestamp service error, retrying ($count/$max_retries)..."
        sleep 2
        continue
      fi
    fi

    # 其他错误或重试耗尽，返回原始退出码
    return $exit_code
  done
}

echo "Using signing identity: $IDENTITY"

# ARM64 应用的默认路径
APP="${APP_OVERRIDE:-release/$DEPLOYMENT_ID/mac-arm64/Zerone.app}"

if [ ! -d "$APP" ]; then
  echo "Error: App not found at $APP"
  exit 1
fi

echo "Signing $APP..."

# 1. 签名所有 .dylib
find "$APP" -name "*.dylib" | while read f; do
  safe_codesign --force --sign "$IDENTITY" --timestamp "$f"
done

# 2. 签名所有 .node
find "$APP" -name "*.node" | while read f; do
  safe_codesign --force --sign "$IDENTITY" --timestamp "$f"
done

# 3. 签名 ShipIt（需要 hardened runtime）
safe_codesign --force --sign "$IDENTITY" --timestamp \
  --options runtime \
  "$APP/Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt"

# 4. 签名所有 Framework（需要 --deep 以包含内部组件，带 hardened runtime）
for fw in "$APP/Contents/Frameworks/"*.framework; do
  safe_codesign --force --deep --sign "$IDENTITY" --timestamp \
    --options runtime \
    "$fw"
done

# 5. 签名所有 Helper（需要 --deep）
for helper in "$APP/Contents/Frameworks/"*.app; do
  safe_codesign --force --deep --sign "$IDENTITY" --timestamp "$helper"
done

# 6. 最后签名主应用（遵循 Apple 建议，不使用 --deep）
safe_codesign --force --sign "$IDENTITY" --timestamp \
  --options runtime \
  --entitlements build/entitlements.mac.plist \
  "$APP"

# 7. 验证
codesign --verify --deep --strict "$APP"
echo "✓ Successfully signed $APP"
