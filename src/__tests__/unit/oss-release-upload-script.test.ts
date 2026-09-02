import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const scriptPath = new URL('../../../scripts/upload-to-oss.sh', import.meta.url);

test('uploads updater manifests to OSS and verifies their public URLs', () => {
  assert.equal(existsSync(scriptPath), true);
  const script = readFileSync(scriptPath, 'utf8');

  assert.match(script, /OSS_BUCKET="\$\{OSS_BUCKET:-zerone-agent\}"/);
  assert.match(script, /OSS_REGION="\$\{OSS_REGION:-cn-hangzhou\}"/);
  assert.match(script, /OSS_ENDPOINT="\$\{OSS_ENDPOINT:-oss-cn-hangzhou\.aliyuncs\.com\}"/);
  assert.match(script, /CDN_DOMAIN="\$\{CDN_DOMAIN:-zerone-agent\.oss-accelerate\.aliyuncs\.com\}"/);
  assert.match(script, /DEPLOYMENT_ID="zerone-cloud"/);
  assert.match(script, /RELEASE_DIR="\$\{RELEASE_DIR:-release\/\$DEPLOYMENT_ID\}"/);
  assert.match(script, /\^\[a-z0-9\]\[a-z0-9-\]\{0,63\}\$/);
  assert.match(script, /ossutil cp -f/);
  assert.match(script, /oss:\/\/\$OSS_BUCKET\/\$OSS_PATH\//);
  assert.match(script, /latest-mac\.yml/);
  assert.match(script, /curl --fail --silent --show-error/);
});

test('notarization uses the same deployment-specific release directory', () => {
  const script = readFileSync(new URL('../../../scripts/notarize.sh', import.meta.url), 'utf8');

  assert.match(script, /DEPLOYMENT_ID="zerone-cloud"/);
  assert.match(script, /RELEASE_DIR="release\/\$DEPLOYMENT_ID"/);
  assert.match(script, /--deployment/);
  assert.match(script, /\^\[a-z0-9\]\[a-z0-9-\]\{0,63\}\$/);
});

test('publishes updater manifests after release artifacts', () => {
  const script = readFileSync(scriptPath, 'utf8');
  const uploadFiles = script.slice(script.indexOf('upload_files()'), script.indexOf('\nmain()'));

  assert.ok(
    uploadFiles.indexOf('for pattern in "${artifact_files[@]}"; do') <
      uploadFiles.indexOf('for pattern in "${manifest_files[@]}"; do'),
  );
});
