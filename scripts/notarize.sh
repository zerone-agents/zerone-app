#!/bin/bash
set -euo pipefail

# Notarize DMG for macOS distribution
#
# Usage:
#   ./scripts/notarize.sh [--deployment <id>] [arch]
#
# Arguments:
#   --deployment - Optional deployment ID. Defaults to zerone-cloud.
#   arch         - Optional architecture filter (arm64 or x64). If omitted, notarizes all DMGs.
#
# Environment variables (required):
#   APPLE_ID           - Apple ID email
#   APPLE_TEAM_ID      - Team ID (e.g., 4U76WQUHY4)
#   APPLE_APP_SPECIFIC_PASSWORD - App-specific password (from appleid.apple.com)
#
# Or use notarytool keychain profile:
#   NOTARYTOOL_CREDENTIALS - Keychain profile name (alternative to above)

DEPLOYMENT_ID="zerone-cloud"
ARCH_FILTER=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --deployment)
      [[ $# -ge 2 ]] || { echo 'Error: --deployment requires a value' >&2; exit 1; }
      DEPLOYMENT_ID="$2"
      shift 2
      ;;
    arm64|x64)
      [[ -z "$ARCH_FILTER" ]] || { echo 'Error: architecture may only be provided once' >&2; exit 1; }
      ARCH_FILTER="$1"
      shift
      ;;
    *)
      echo "Error: Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! "$DEPLOYMENT_ID" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]]; then
  echo "Error: Invalid deployment ID: $DEPLOYMENT_ID" >&2
  exit 1
fi

RELEASE_DIR="release/$DEPLOYMENT_ID"

if [[ ! -d "$RELEASE_DIR" ]]; then
  echo "Error: release directory not found" >&2
  exit 1
fi

# Find DMG files
if [[ -n "$ARCH_FILTER" ]]; then
  DMG_FILES=$(find "$RELEASE_DIR" -maxdepth 1 -name "*-${ARCH_FILTER}.dmg" -type f | sort)
else
  DMG_FILES=$(find "$RELEASE_DIR" -maxdepth 1 -name "*.dmg" -type f | sort)
fi

if [[ -z "$DMG_FILES" ]]; then
  echo "Error: No DMG files found in $RELEASE_DIR" >&2
  [[ -n "$ARCH_FILTER" ]] && echo "  (filtered by arch: $ARCH_FILTER)" >&2
  exit 1
fi

# Build notarytool credentials args
if [[ -n "${NOTARYTOOL_CREDENTIALS:-}" ]]; then
  NOTARY_ARGS="--keychain-profile $NOTARYTOOL_CREDENTIALS"
elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
  NOTARY_ARGS="--apple-id $APPLE_ID --team-id $APPLE_TEAM_ID --password $APPLE_APP_SPECIFIC_PASSWORD"
elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_PASSWORD:-}" ]]; then
  NOTARY_ARGS="--apple-id $APPLE_ID --team-id $APPLE_TEAM_ID --password $APPLE_APP_PASSWORD"
else
  echo "Error: Missing credentials. Provide either:" >&2
  echo "  - NOTARYTOOL_CREDENTIALS (keychain profile name), or" >&2
  echo "  - APPLE_ID, APPLE_TEAM_ID, and APPLE_APP_SPECIFIC_PASSWORD (or APPLE_APP_PASSWORD)" >&2
  exit 1
fi

echo "[notarize] Found DMG files:"
echo "$DMG_FILES" | while read -r f; do echo "  - $(basename "$f")"; done
echo ""

for DMG_PATH in $DMG_FILES; do
  ABS_PATH="$(cd "$(dirname "$DMG_PATH")" && pwd)/$(basename "$DMG_PATH")"
  FILE_NAME="$(basename "$ABS_PATH")"

  echo "[notarize] Submitting $FILE_NAME for notarization..."

  # Submit and wait for completion (tee to show progress in real-time)
  SUBMIT_OUTPUT=$(xcrun notarytool submit "$ABS_PATH" $NOTARY_ARGS --wait 2>&1 | tee /dev/tty) || {
    echo "[notarize] ✗ Submission failed" >&2
    echo "$SUBMIT_OUTPUT" >&2
    exit 1
  }

  # Check if successful
  if echo "$SUBMIT_OUTPUT" | grep -q "status: Accepted"; then
    echo "[notarize] ✓ Notarization successful!"
  else
    echo "[notarize] ✗ Notarization failed" >&2
    echo "$SUBMIT_OUTPUT" >&2
    exit 1
  fi

  # Staple the ticket
  echo "[notarize] Stapling ticket to $FILE_NAME..."
  xcrun stapler staple "$ABS_PATH" || {
    echo "[notarize] ✗ Stapling failed" >&2
    exit 1
  }
  echo "[notarize] ✓ Ticket stapled successfully"

  # Verify
  echo "[notarize] Verifying staple..."
  xcrun stapler validate "$ABS_PATH" || {
    echo "[notarize] ✗ Validation failed" >&2
    exit 1
  }
  echo "[notarize] ✓ Validation passed"

  echo ""
done

echo "[notarize] Done! All DMGs are notarized and ready for distribution."
