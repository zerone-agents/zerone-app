#!/bin/bash
# Upload release files to Tencent COS
# Usage: ./scripts/upload-to-cos.sh

set -e

# Configuration - override with environment variables or edit here
COS_BUCKET="${COS_BUCKET:-zerone-1347074397}"
COS_REGION="${COS_REGION:-ap-shanghai}"
RELEASE_DIR="${RELEASE_DIR:-release}"
COS_PATH="${COS_PATH:-updates}"
CDN_DOMAIN="${CDN_DOMAIN:-zerone-agent.oss-accelerate.aliyuncs.com}"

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

# Verify macOS DMG files are notarized
check_mac_notarization() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    log_info "Skipping macOS notarization check (not on macOS)"
    return
  fi

  local has_unnotarized=0

  for file in "$RELEASE_DIR"/*.dmg; do
    if [ ! -f "$file" ]; then
      continue
    fi

    local filename=$(basename "$file")
    log_info "Checking notarization on $filename ..."

    if xcrun stapler validate "$file" &>/dev/null; then
      log_info "  ✓ Notarization valid"
    else
      log_error "  ✗ Not notarized or staple missing"
      log_error "  The DMG at $file is not notarized."
      log_error "  Please run './scripts/notarize.sh' first."
      has_unnotarized=1
    fi
  done

  if [ "$has_unnotarized" -ne 0 ]; then
    log_error "Refusing to upload — macOS notarization check failed."
    exit 1
  fi
}

# Verify macOS .app bundles have hardened runtime enabled
check_mac_signing() {
  # Skip on non-macOS platforms
  if [[ "$(uname -s)" != "Darwin" ]]; then
    log_info "Skipping macOS signing check (not on macOS)"
    return
  fi

  local release_dir="$RELEASE_DIR"
  local has_unsigned=0

  for arch_dir in mac-arm64 mac mac-x64; do
    local app_path="$release_dir/$arch_dir/Zerone.app"
    if [ ! -d "$app_path" ]; then
      continue
    fi

    log_info "Checking signature on $arch_dir/Zerone.app ..."

    local flags
    flags=$(codesign -d --verbose=2 "$app_path" 2>&1 | grep -o 'flags=.*' | head -1) || true

    if echo "$flags" | grep -q 'runtime'; then
      log_info "  ✓ Hardened runtime: $flags"
    else
      log_error "  ✗ Missing hardened runtime: ${flags:-flags=(none)}"
      log_error "  The .app at $app_path is not signed with --options runtime."
      log_error "  This will cause Gatekeeper rejection on macOS."
      log_error "  Please rebuild with proper signing."
      has_unsigned=1
    fi
  done

  if [ "$has_unsigned" -ne 0 ]; then
    log_error "Refusing to upload — macOS signing check failed."
    exit 1
  fi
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
  for pattern in "latest-mac.yml" "latest.yml" "*.dmg" "*.dmg.blockmap" "*.zip" "*.zip.blockmap" "*.exe" "*.exe.blockmap"; do
    for file in $release_dir/$pattern; do
      if [ -f "$file" ]; then
        ((++total_files))
      fi
    done
  done

  if [ "$total_files" -eq 0 ]; then
    log_error "No release files found in $RELEASE_DIR"
    log_info "Expected files: latest-mac.yml, latest.yml, *.dmg, *.exe, *.blockmap"
    exit 1
  fi

  log_info "Found $total_files files to upload"

  # Upload DMG files (macOS)
  for file in $release_dir/*.dmg; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/"

      # Extract arch and create latest symlink copy
      local arch=""
      if [[ "$filename" == *"-arm64."* ]]; then
        arch="arm64"
      elif [[ "$filename" == *"-x64."* ]]; then
        arch="x64"
      fi

      if [ -n "$arch" ]; then
        local latest_name="Zerone-latest-${arch}.dmg"
        log_info "Creating latest copy: $latest_name"
        coscli cp "cos://$bucket/$cos_path/$filename" "cos://$bucket/apps/$latest_name"
      fi

      ((++uploaded_files))
    fi
  done

  # Upload DMG blockmap files
  for file in $release_dir/*.dmg.blockmap; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/"
      ((++uploaded_files))
    fi
  done

  # Upload ZIP files (macOS update packages)
  for file in $release_dir/*.zip; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/"
      ((++uploaded_files))
    fi
  done

  # Upload ZIP blockmap files
  for file in $release_dir/*.zip.blockmap; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/"
      ((++uploaded_files))
    fi
  done

  # Upload EXE files (Windows)
  for file in $release_dir/*.exe; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/"
      ((++uploaded_files))

      local arch=""
      if [[ "$filename" == *"-x64.exe" ]]; then
        arch="x64"
      elif [[ "$filename" == *"-arm64.exe" ]]; then
        arch="arm64"
      fi

      if [ -n "$arch" ]; then
        local latestName="Zerone-latest-${arch}.exe"
        log_info "Creating latest copy: $latestName"
        coscli cp "cos://$bucket/$cos_path/$filename" "cos://$bucket/apps/$latestName"
      fi
    fi
  done

  # Upload EXE blockmap files
  for file in $release_dir/*.exe.blockmap; do
    if [ -f "$file" ]; then
      local filename=$(basename "$file")
      log_info "Uploading: $filename"
      coscli cp "$file" "cos://$bucket/$cos_path/"
      ((++uploaded_files))
    fi
  done

  # Upload latest-mac.yml
  if [ -f "$release_dir/latest-mac.yml" ]; then
    log_info "Uploading: latest-mac.yml"
    coscli cp "$release_dir/latest-mac.yml" "cos://$bucket/$cos_path/"
    log_info "Creating latest copy: latest-mac.yml"
    coscli cp "cos://$bucket/$cos_path/latest-mac.yml" "cos://$bucket/apps/latest-mac.yml"
    ((++uploaded_files))
  fi

  # Upload latest.yml
  if [ -f "$release_dir/latest.yml" ]; then
    log_info "Uploading: latest.yml"
    coscli cp "$release_dir/latest.yml" "cos://$bucket/$cos_path/"
    log_info "Creating latest copy: latest.yml"
    coscli cp "cos://$bucket/$cos_path/latest.yml" "cos://$bucket/apps/latest.yml"
    ((++uploaded_files))
  fi

  log_info "Uploaded $uploaded_files/$total_files files"

  if [ "$uploaded_files" -eq "$total_files" ]; then
    log_info "✓ All files uploaded successfully!"
    echo ""
    echo "Update URLs:"
    echo "  macOS: https://$bucket.cos.$region.myqcloud.com/$cos_path/latest-mac.yml"
    echo "  Windows: https://$bucket.cos.$region.myqcloud.com/$cos_path/latest.yml"
    echo ""
    echo "Latest Version Downloads (fixed name):"
    echo "  macOS arm64: https://$bucket.cos.$region.myqcloud.com/apps/Zerone-latest-arm64.dmg"
    echo "  macOS x64:   https://$bucket.cos.$region.myqcloud.com/apps/Zerone-latest-x64.dmg"
    echo "  Windows:    https://$bucket.cos.$region.myqcloud.com/apps/Zerone-latest-x64.exe"
    if [ -n "$CDN_DOMAIN" ]; then
      echo ""
      echo "CDN URLs:"
      echo "  macOS: https://$CDN_DOMAIN/$cos_path/latest-mac.yml"
      echo "  Windows: https://$CDN_DOMAIN/$cos_path/latest.yml"
      echo ""
      echo "Latest Version Downloads (CDN):"
      echo "  macOS arm64: https://$CDN_DOMAIN/apps/Zerone-latest-arm64.dmg"
      echo "  macOS x64:   https://$CDN_DOMAIN/apps/Zerone-latest-x64.dmg"
      echo "  Windows:    https://$CDN_DOMAIN/apps/Zerone-latest-x64.exe"
    fi
  else
    log_error "Some files failed to upload"
    exit 1
  fi
}

# Main
main() {
  echo "========================================"
  echo "Zerone Release Upload to COS"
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
  check_mac_signing
  check_mac_notarization
  upload_files
}

main "$@"