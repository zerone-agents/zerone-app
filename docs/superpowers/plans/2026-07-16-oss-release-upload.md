# OSS Release Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upload Electron release manifests and artifacts to the Alibaba Cloud OSS prefix consumed by the configured generic updater.

**Architecture:** Replace the legacy COS-specific shell script with an OSS-specific script that keeps the existing release preflight checks. The script delegates uploads to `ossutil`, uses explicit environment configuration for the target bucket and signing region, and confirms public manifest availability after successful upload.

**Tech Stack:** Bash, ossutil 2.x, curl, Electron Builder release artifacts.

## Global Constraints

- Do not change `electron-builder.yml`'s generic updater URL.
- Keep macOS signing and notarization validation before upload.
- Require an already-configured `ossutil` identity with OSS upload permissions.
- Upload all updater manifests and their artifacts to `updates/` by default.
- Default `OSS_BUCKET` to `zerone-agent`, `OSS_REGION` to `cn-hangzhou`, and the upload endpoint to `oss-cn-hangzhou-internal.aliyuncs.com`.

---

### Task 1: Define regression coverage for the OSS upload contract

**Files:**
- Create: `src/__tests__/unit/oss-release-upload-script.test.ts`
- Modify: `scripts/upload-to-oss.sh`
- Delete: `scripts/upload-to-cos.sh`

**Interfaces:**
- Consumes: `scripts/upload-to-oss.sh` as plain text.
- Produces: source-level verification that the release script requires OSS configuration, invokes `ossutil`, uploads manifests to `updates/`, and checks public manifest URLs.

- [x] **Step 1: Write the failing test**

```ts
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const scriptPath = new URL('../../../scripts/upload-to-oss.sh', import.meta.url);

test('uploads updater manifests to OSS and verifies their public URLs', () => {
  assert.equal(existsSync(scriptPath), true);
  const script = readFileSync(scriptPath, 'utf8');
  assert.match(script, /OSS_BUCKET=\"\$\{OSS_BUCKET:-\}\"/);
  assert.match(script, /OSS_REGION=\"\$\{OSS_REGION:-\}\"/);
  assert.match(script, /ossutil cp -f/);
  assert.match(script, /oss:\/\/\$bucket\/\$oss_path\//);
  assert.match(script, /latest-mac\.yml/);
  assert.match(script, /curl --fail --silent --show-error/);
});
```

- [x] **Step 2: Run the test to verify it fails**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/oss-release-upload-script.test.ts
```

Expected: failure because `scripts/upload-to-oss.sh` does not exist.

### Task 2: Replace COS upload mechanics with OSS upload mechanics

**Files:**
- Create: `scripts/upload-to-oss.sh`
- Delete: `scripts/upload-to-cos.sh`
- Modify: `src/__tests__/unit/oss-release-upload-script.test.ts`

**Interfaces:**
- Consumes: `OSS_BUCKET`, `OSS_REGION`, optional `OSS_ENDPOINT`, `OSS_PATH`, `CDN_DOMAIN`, and `RELEASE_DIR` environment variables.
- Produces: an executable `scripts/upload-to-oss.sh` that exits non-zero on missing configuration, upload failure, or inaccessible public manifest.

- [x] **Step 1: Implement the minimal OSS configuration and upload helper**

```bash
OSS_BUCKET="${OSS_BUCKET:-}"
OSS_REGION="${OSS_REGION:-}"
OSS_ENDPOINT="${OSS_ENDPOINT:-oss-accelerate.aliyuncs.com}"
OSS_PATH="${OSS_PATH:-updates}"
CDN_DOMAIN="${CDN_DOMAIN:-${OSS_BUCKET}.${OSS_ENDPOINT}}"

upload_file() {
  local file="$1"
  log_info "Uploading: $(basename "$file")"
  ossutil cp -f "$file" "oss://$OSS_BUCKET/$OSS_PATH/" \
    --endpoint "$OSS_ENDPOINT" \
    --region "$OSS_REGION"
}
```

- [x] **Step 2: Preserve preflight checks and upload every updater artifact**

Keep the existing signing and notarization functions. Replace each `coscli cp` invocation with `upload_file` for DMG, ZIP, EXE, blockmap, `latest-mac.yml`, and `latest.yml`; remove `/apps/` copies because they are not updater inputs.

- [x] **Step 3: Verify public updater manifests after upload**

```bash
verify_manifest() {
  local manifest="$1"
  [ -f "$RELEASE_DIR/$manifest" ] || return 0
  curl --fail --silent --show-error --max-time 30 \
    "https://$CDN_DOMAIN/$OSS_PATH/$manifest" >/dev/null
}
```

- [x] **Step 4: Run the focused test to verify it passes**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/oss-release-upload-script.test.ts
```

Expected: one passing test.

- [x] **Step 5: Run static script validation and the full repository test suite**

Run:

```bash
bash -n scripts/upload-to-oss.sh
npm run test
```

Expected: Bash syntax validation succeeds and all unit tests pass.

- [ ] **Step 6: Commit the implementation**

```bash
git add scripts/upload-to-oss.sh scripts/upload-to-cos.sh src/__tests__/unit/oss-release-upload-script.test.ts
git commit -m "fix: upload releases to OSS"
```
