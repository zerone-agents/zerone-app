#!/bin/bash
set -e

# 获取脚本所在目录，并切换到项目根目录
cd "$(dirname "$0")/.."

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

echo "Using signing identity: $IDENTITY"

# ARM64 应用的默认路径
APP="${1:-release/mac-arm64/Yi-One.app}"

if [ ! -d "$APP" ]; then
  echo "Error: App not found at $APP"
  exit 1
fi

echo "Signing $APP..."

# 1. 签名所有 .dylib
find "$APP" -name "*.dylib" | while read f; do
  codesign --force --sign "$IDENTITY" --timestamp "$f"
done

# 2. 签名所有 .node
find "$APP" -name "*.node" | while read f; do
  codesign --force --sign "$IDENTITY" --timestamp "$f"
done

# 3. 签名 ShipIt（需要 hardened runtime）
codesign --force --sign "$IDENTITY" --timestamp \
  --options runtime \
  "$APP/Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt"

# 4. 签名所有 Framework（带 hardened runtime）
for fw in "$APP/Contents/Frameworks/"*.framework; do
  codesign --force --sign "$IDENTITY" --timestamp \
    --options runtime \
    "$fw"
done

# 5. 签名所有 Helper
for helper in "$APP/Contents/Frameworks/"*.app; do
  codesign --force --sign "$IDENTITY" --timestamp "$helper"
done

# 6. 最后签名主应用（带 hardened runtime）
codesign --force --deep --sign "$IDENTITY" --timestamp \
  --options runtime \
  --entitlements build/entitlements.mac.plist \
  "$APP"

# 7. 验证
codesign --verify --deep --strict "$APP"
echo "✓ Successfully signed $APP"
