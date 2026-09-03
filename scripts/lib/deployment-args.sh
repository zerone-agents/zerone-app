#!/bin/bash

parse_deployment_args() {
  DEPLOYMENT_ID="zerone-cloud"
  DEPLOYMENT_REMAINING_ARGS=()
  local deployment_seen=0

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --deployment)
        [[ "$deployment_seen" -eq 0 ]] || {
          echo 'Error: --deployment may only be provided once' >&2
          return 1
        }
        [[ $# -ge 2 && -n "$2" && "$2" != -* ]] || {
          echo 'Error: --deployment requires a value' >&2
          return 1
        }
        DEPLOYMENT_ID="$2"
        deployment_seen=1
        shift 2
        ;;
      *)
        DEPLOYMENT_REMAINING_ARGS+=("$1")
        shift
        ;;
    esac
  done

  if [[ ! "$DEPLOYMENT_ID" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]]; then
    echo "Error: Invalid deployment ID: $DEPLOYMENT_ID" >&2
    return 1
  fi
}
