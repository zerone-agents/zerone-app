import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const scriptPath = new URL('../../../scripts/upload-to-oss.sh', import.meta.url);

test('uploads updater manifests to OSS and verifies their public URLs', () => {
  assert.equal(existsSync(scriptPath), true);
  const script = readFileSync(scriptPath, 'utf8');

  assert.match(script, /OSS_REGION="\$\{OSS_REGION:-cn-hangzhou\}"/);
  assert.match(script, /OSS_ENDPOINT="\$\{OSS_ENDPOINT:-oss-cn-hangzhou\.aliyuncs\.com\}"/);
  assert.match(script, /DEPLOYMENT_ID="zerone-cloud"/);
  assert.match(script, /RELEASE_DIR="\$\{RELEASE_DIR:-release\/\$DEPLOYMENT_ID\}"/);
  assert.match(script, /\^\[a-z0-9\]\[a-z0-9-\]\{0,63\}\$/);
  assert.match(script, /resolve-deployment-publish\.ts/);
  assert.doesNotMatch(script, /OSS_BUCKET="\$\{OSS_BUCKET:-/);
  assert.doesNotMatch(script, /OSS_PATH="\$\{OSS_PATH:-/);
  assert.match(script, /ossutil cp -f/);
  assert.match(script, /oss:\/\/\$OSS_BUCKET\/\$OSS_PATH\//);
  assert.match(script, /latest-mac\.yml/);
  assert.match(script, /curl --fail --silent --show-error/);
});

test('refuses to upload a deployment whose updates are disabled', () => {
  const result = spawnSync('bash', [scriptPath.pathname, '--deployment', 'private-ayu'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /updates disabled and cannot be uploaded/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /ossutil not found/);
});

test('notarization uses the same deployment-specific release directory', () => {
  const script = readFileSync(new URL('../../../scripts/notarize.sh', import.meta.url), 'utf8');

  assert.match(script, /DEPLOYMENT_ID="zerone-cloud"/);
  assert.match(script, /RELEASE_DIR="release\/\$DEPLOYMENT_ID"/);
  assert.match(script, /--deployment/);
  assert.match(script, /\^\[a-z0-9\]\[a-z0-9-\]\{0,63\}\$/);
});

test('standalone signing scripts use deployment-specific defaults', () => {
  for (const [filename, outputDir] of [
    ['sign-arm64.sh', 'mac-arm64'],
    ['sign-x64.sh', 'mac'],
  ]) {
    const script = readFileSync(new URL(`../../../scripts/${filename}`, import.meta.url), 'utf8');
    assert.match(script, /DEPLOYMENT_ID="zerone-cloud"/);
    assert.match(script, /--deployment/);
    assert.ok(script.includes(`release/$DEPLOYMENT_ID/${outputDir}/Zerone.app`));
  }
});

test('publishes updater manifests after release artifacts', () => {
  const script = readFileSync(scriptPath, 'utf8');
  const uploadFiles = script.slice(script.indexOf('upload_files()'), script.indexOf('\nmain()'));

  assert.ok(
    uploadFiles.indexOf('for pattern in "${artifact_files[@]}"; do') <
      uploadFiles.indexOf('for pattern in "${manifest_files[@]}"; do'),
  );
});
