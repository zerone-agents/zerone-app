#!/bin/bash
# Upload release files to Tencent COS
# Usage: ./scripts/upload-to-cos.sh

set -e

# Configuration - override with environment variables or edit here
COS_BUCKET="${COS_BUCKET:-yione-1347074397}"
COS_REGION="${COS_REGION:-ap-shanghai}"
RELEASE_DIR="${RELEASE_DIR:-release}"
COS_PATH="${COS_PATH:-updates}"
CDN_DOMAIN="${CDN_DOMAIN:-cos.yioneai.cn}"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log_info() {
  echo -e "${GREEN}[INFO]${NC} $1"
}

log_warn() {
  echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
  echo -e "${RED}[ERROR]${NC} $1"
}

# Check if coscli is installed
check_coscli() {
  if ! command -v coscli &> /dev/null; then
    log_error "coscli not found. Please install it first:"
    echo "  macOS:   brew install coscli"
    echo "  Windows: Download from https://cloud.tencent.com/document/product/436/63144"
    echo "  Linux:   Download from https://cloud.tencent.com/document/product/436/63144"
    exit 1
  fi
  log_info "coscli found: $(coscli --version 2>/dev/null || echo 'installed')"
}

# Check if release directory exists
check_release_dir() {
  if [ ! -d "$RELEASE_DIR" ]; then
    log_error "Release directory not found: $RELEASE_DIR"
    log_info "Please run 'npm run electron:pack' first"
    exit 1
  fi
  log_info "Release directory: $RELEASE_DIR"
}

# Upload files to COS
upload_files() {
  local bucket="$COS_BUCKET"
  local region="$COS_REGION"
  local cos_path="$COS_PATH"
  local release_dir="$RELEASE_DIR"

  local total_files=0
  local uploaded_files=0

  # Count files
  for pattern in "latest-mac.yml" "latest.yml" "*.dmg" "*.dmg.blockmap" "*.exe" "*.exe.blockmap"; do
    for file in $release_dir/$pattern; do
      if [ -f "$file" ]; then
        ((total_files++))
      fi
    done
  done

  if [ "$total_files" -eq 0 ]; then
    log_error "No release files found in $RELEASE_DIR"
    log_info "Expected files: latest-mac.yml, latest.yml, *.dmg, *.exe, *.blockmap"
    exit 1
  fi

  log_info "Found $total_files files to upload"

  # Upload latest-mac.yml
  if [ -f "$release_dir/latest-mac.yml" ]; then
    log_info "Uploading: latest-mac.yml"
    coscli cp "$release_dir/latest-mac.yml" "cos://$bucket/$cos_path/" --quiet
    ((uploaded_files++))
  fi

  # Upload latest.yml
  if [ -f "$release_dir/latest.yml" ]; then
    log_info "Uploading: latest.yml"
    coscli cp "$release_dir/latest.yml" "cos://$bucket/$cos_path/" --quiet
    ((uploaded_files++))
  fi

  # Upload DMG files (macOS)
  for file in $release_dir/*.dmg; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/" --quiet
      ((uploaded_files++))
    fi
  done

  # Upload DMG blockmap files
  for file in $release_dir/*.dmg.blockmap; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/" --quiet
      ((uploaded_files++))
    fi
  done

  # Upload EXE files (Windows)
  for file in $release_dir/*.exe; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/" --quiet
      ((uploaded_files++))
    fi
  done

  # Upload EXE blockmap files
  for file in $release_dir/*.exe.blockmap; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/" --quiet
      ((uploaded_files++))
    fi
  done

  log_info "Uploaded $uploaded_files/$total_files files"

  if [ "$uploaded_files" -eq "$total_files" ]; then
    log_info "✓ All files uploaded successfully!"
    echo ""
    echo "Update URLs:"
    echo "  macOS: https://$bucket.cos.$region.myqcloud.com/$cos_path/latest-mac.yml"
    echo "  Windows: https://$bucket.cos.$region.myqcloud.com/$cos_path/latest.yml"
    if [ -n "$CDN_DOMAIN" ]; then
      echo ""
      echo "CDN URLs:"
      echo "  macOS: https://$CDN_DOMAIN/$cos_path/latest-mac.yml"
      echo "  Windows: https://$CDN_DOMAIN/$cos_path/latest.yml"
    fi
  else
    log_error "Some files failed to upload"
    exit 1
  fi
}

# Main
main() {
  echo "========================================"
  echo "Yi-One Release Upload to COS"
  echo "========================================"
  echo ""
  echo "Configuration:"
  echo "  Bucket: $COS_BUCKET"
  echo "  Region: $COS_REGION"
  echo "  Release Dir: $RELEASE_DIR"
  echo "  COS Path: $COS_PATH"
  echo ""
  
  check_coscli
  check_release_dir
  upload_files
}

main "$@"