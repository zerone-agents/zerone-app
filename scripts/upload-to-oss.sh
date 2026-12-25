#!/bin/bash
# Upload Electron release files to Alibaba Cloud OSS.
# Usage: ./scripts/upload-to-oss.sh [--deployment <id>]

set -e

OSS_REGION="${OSS_REGION:-cn-hangzhou}"
OSS_ENDPOINT="${OSS_ENDPOINT:-oss-cn-hangzhou.aliyuncs.com}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/deployment-args.sh"
parse_deployment_args "$@"
if [[ "${#DEPLOYMENT_REMAINING_ARGS[@]}" -gt 0 ]]; then
  echo "Error: Unknown argument: ${DEPLOYMENT_REMAINING_ARGS[0]}" >&2
  exit 1
fi

RELEASE_DIR="${RELEASE_DIR:-release/$DEPLOYMENT_ID}"

PUBLISH_TARGET=$(node --import tsx scripts/resolve-deployment-publish.ts --deployment "$DEPLOYMENT_ID") || exit 1
while IFS='=' read -r key value; do
  case "$key" in
    OSS_BUCKET) OSS_BUCKET="$value" ;;
    OSS_PATH) OSS_PATH="$value" ;;
    CDN_DOMAIN) CDN_DOMAIN="$value" ;;
  esac
done <<< "$PUBLISH_TARGET"

if [[ -z "${OSS_BUCKET:-}" || -z "${OSS_PATH:-}" || -z "${CDN_DOMAIN:-}" ]]; then
  echo 'Error: Deployment publish target is incomplete' >&2
  exit 1
fi

OSS_PATH="${OSS_PATH#/}"
OSS_PATH="${OSS_PATH%/}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log_info() {
  echo -e "${GREEN}[INFO]${NC} $1"
}

log_warn() {
  echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
  echo -e "${RED}[ERROR]${NC} $1"
}

check_configuration() {
  local missing=0

  if [ -z "$OSS_BUCKET" ]; then
    log_error 'OSS_BUCKET is required'
    missing=1
  fi
  if [ -z "$OSS_REGION" ]; then
    log_error 'OSS_REGION is required'
    missing=1
  fi
  if [ -z "$OSS_PATH" ]; then
    log_error 'OSS_PATH must not be empty'
    missing=1
  fi
  if [ "$missing" -ne 0 ]; then
    exit 1
  fi
}

check_ossutil() {
  if ! command -v ossutil &> /dev/null; then
    log_error 'ossutil not found. Install and configure ossutil 2.x first.'
    exit 1
  fi
  log_info "ossutil found: $(ossutil version 2>/dev/null || echo 'installed')"
}

check_release_dir() {
  if [ ! -d "$RELEASE_DIR" ]; then
    log_error "Release directory not found: $RELEASE_DIR"
    log_info 'Please run npm run electron:pack first'
    exit 1
  fi
  log_info "Release directory: $RELEASE_DIR"
}

check_mac_notarization() {
  if [[ "$(uname -s)" != 'Darwin' ]]; then
    log_info 'Skipping macOS notarization check (not on macOS)'
    return
  fi

  local has_unnotarized=0
  for file in "$RELEASE_DIR"/*.dmg; do
    [ -f "$file" ] || continue

    local filename
    filename=$(basename "$file")
    log_info "Checking notarization on $filename ..."

    if xcrun stapler validate "$file" &>/dev/null; then
      log_info '  ✓ Notarization valid'
    else
      log_error '  ✗ Not notarized or staple missing'
      log_error "  The DMG at $file is not notarized."
      log_error '  Please run ./scripts/notarize.sh first.'
      has_unnotarized=1
    fi
  done

  if [ "$has_unnotarized" -ne 0 ]; then
    log_error 'Refusing to upload — macOS notarization check failed.'
    exit 1
  fi
}

check_mac_signing() {
  if [[ "$(uname -s)" != 'Darwin' ]]; then
    log_info 'Skipping macOS signing check (not on macOS)'
    return
  fi

  local has_unsigned=0
  for arch_dir in mac-arm64 mac mac-x64; do
    local app_path="$RELEASE_DIR/$arch_dir/Zerone.app"
    [ -d "$app_path" ] || continue

    log_info "Checking signature on $arch_dir/Zerone.app ..."

    local flags
    flags=$(codesign -d --verbose=2 "$app_path" 2>&1 | grep -o 'flags=.*' | head -1) || true

    if echo "$flags" | grep -q 'runtime'; then
      log_info "  ✓ Hardened runtime: $flags"
    else
      log_error "  ✗ Missing hardened runtime: ${flags:-flags=(none)}"
      log_error "  The .app at $app_path is not signed with --options runtime."
      has_unsigned=1
    fi
  done

  if [ "$has_unsigned" -ne 0 ]; then
    log_error 'Refusing to upload — macOS signing check failed.'
    exit 1
  fi
}

upload_file() {
  local file="$1"
  log_info "Uploading: $(basename "$file")"
  ossutil cp -f "$file" "oss://$OSS_BUCKET/$OSS_PATH/" \
    --endpoint "$OSS_ENDPOINT" \
    --region "$OSS_REGION"
}

upload_matching_files() {
  local pattern="$1"
  local file
  for file in "$RELEASE_DIR"/$pattern; do
    [ -f "$file" ] || continue
    upload_file "$file"
  done
}

verify_manifest() {
  local manifest="$1"
  [ -f "$RELEASE_DIR/$manifest" ] || return 0

  local manifest_url="https://$CDN_DOMAIN/$OSS_PATH/$manifest"
  log_info "Verifying: $manifest_url"
  curl --fail --silent --show-error --max-time 30 "$manifest_url" >/dev/null
}

upload_files() {
  # Upload artifacts before manifests. The updater treats a manifest as a
  # published release, so it must never reference files that are still pending.
  local artifact_files=(
    '*.dmg'
    '*.dmg.blockmap'
    '*.zip'
    '*.zip.blockmap'
    '*.exe'
    '*.exe.blockmap'
  )
  local manifest_files=(
    'latest-mac.yml'
    'latest.yml'
  )
  local total_files=0
  local pattern file

  for pattern in "${artifact_files[@]}" "${manifest_files[@]}"; do
    for file in "$RELEASE_DIR"/$pattern; do
      [ -f "$file" ] && ((++total_files))
    done
  done

  if [ "$total_files" -eq 0 ]; then
    log_error "No release files found in $RELEASE_DIR"
    log_info 'Expected files: latest-mac.yml, latest.yml, *.dmg, *.zip, *.exe, *.blockmap'
    exit 1
  fi

  log_info "Found $total_files files to upload"
  if [ -f "$RELEASE_DIR/latest-mac.yml" ]; then
    log_info 'Verifying latest-mac.yml and referenced ZIP artifacts'
    node --import tsx scripts/mac-update-manifest.ts --release-dir "$RELEASE_DIR"
  fi
  for pattern in "${artifact_files[@]}"; do
    upload_matching_files "$pattern"
  done

  log_info 'Publishing updater manifests after release artifacts'
  for pattern in "${manifest_files[@]}"; do
    upload_matching_files "$pattern"
  done

  verify_manifest 'latest-mac.yml'
  verify_manifest 'latest.yml'

  log_info "✓ Uploaded and verified $total_files release files"
}

main() {
  echo '========================================'
  echo 'Zerone Release Upload to OSS'
  echo '========================================'
  echo

  check_configuration
  log_info "Bucket: $OSS_BUCKET"
  log_info "Region: $OSS_REGION"
  log_info "Endpoint: $OSS_ENDPOINT"
  log_info "Object prefix: $OSS_PATH"
  log_info "Public domain: $CDN_DOMAIN"

  check_ossutil
  check_release_dir
  check_mac_signing
  check_mac_notarization
  upload_files
}

main "$@"
