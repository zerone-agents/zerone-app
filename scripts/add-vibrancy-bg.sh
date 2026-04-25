#!/bin/bash

# 脚本：为 macOS Dock 图标添加毛玻璃效果背景
# 使用方法：./add-vibrancy-bg.sh [input.icns] [output.icns] [light|dark]

set -e

INPUT="${1:-icon.icns}"
OUTPUT="${2:-icon-vibrancy.icns}"
MODE="${3:-light}"

# 创建临时目录
TMPDIR=$(mktemp -d)
trap "rm -rf $TMPDIR" EXIT

# 从 icns 提取最大尺寸图像
echo "Extracting source image..."
sips -s format png "$INPUT" --out "$TMPDIR/source.png"

# 获取图像尺寸
WIDTH=$(sips -g pixelWidth "$TMPDIR/source.png" | tail -1 | awk '{print $2}')
HEIGHT=$(sips -g pixelHeight "$TMPDIR/source.png" | tail -1 | awk '{print $2}')

# 创建毛玻璃背景
echo "Creating vibrancy background..."
if [ "$MODE" = "dark" ]; then
  # 深色模式：半透明黑色背景 + 模糊
  convert "$TMPDIR/source.png" \
    -fill "rgba(0,0,0,0.4)" -colorize 100% \
    -blur 0x8 \
    "$TMPDIR/vibrancy-bg.png"
else
  # 浅色模式：半透明白色背景 + 模糊
  convert "$TMPDIR/source.png" \
    -fill "rgba(255,255,255,0.6)" -colorize 100% \
    -blur 0x8 \
    "$TMPDIR/vibrancy-bg.png"
fi

# 合并背景和原图
echo "Compositing..."
convert "$TMPDIR/vibrancy-bg.png" "$TMPDIR/source.png" \
  -gravity center -composite \
  "$TMPDIR/final.png"

# 转换为 icns
echo "Converting to icns..."
mkdir -p "$TMPDIR/icon.iconset"

# 生成各种尺寸
for size in 16 32 64 128 256 512; do
  sips -z $size $size "$TMPDIR/final.png" --out "$TMPDIR/icon.iconset/icon_${size}x${size}.png"
  if [ $size -lt 512 ]; then
    sips -z $((size*2)) $((size*2)) "$TMPDIR/final.png" --out "$TMPDIR/icon.iconset/icon_${size}x${size}@2x.png"
  fi
done

# 生成 icns 文件
iconutil -c icns "$TMPDIR/icon.iconset" -o "$OUTPUT"

echo "Done! Output: $OUTPUT"