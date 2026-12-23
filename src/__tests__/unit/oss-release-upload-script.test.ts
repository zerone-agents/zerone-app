import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const scriptPath = new URL('../../../scripts/upload-to-oss.sh', import.meta.url);
const releaseScripts = [
  'sign-arm64.sh',
  'sign-x64.sh',
  'notarize.sh',
  'upload-to-oss.sh',
];

test('uploads updater manifests to OSS and verifies their public URLs', () => {
  assert.equal(existsSync(scriptPath), true);
  const script = readFileSync(scriptPath, 'utf8');

  assert.match(script, /OSS_REGION="\$\{OSS_REGION:-cn-hangzhou\}"/);
  assert.match(script, /OSS_ENDPOINT="\$\{OSS_ENDPOINT:-oss-cn-hangzhou\.aliyuncs\.com\}"/);
  assert.match(script, /RELEASE_DIR="\$\{RELEASE_DIR:-release\/\$DEPLOYMENT_ID\}"/);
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

  assert.match(script, /RELEASE_DIR="release\/\$DEPLOYMENT_ID"/);
  assert.match(script, /--deployment/);
});

test('standalone signing scripts use deployment-specific defaults', () => {
  for (const [filename, outputDir] of [
    ['sign-arm64.sh', 'mac-arm64'],
    ['sign-x64.sh', 'mac'],
  ]) {
    const script = readFileSync(new URL(`../../../scripts/${filename}`, import.meta.url), 'utf8');
    assert.ok(script.includes(`release/$DEPLOYMENT_ID/${outputDir}/Zerone.app`));
  }
});

test('release scripts share deployment argument parsing and validation', () => {
  for (const filename of releaseScripts) {
    const scriptUrl = new URL(`../../../scripts/${filename}`, import.meta.url);
    const script = readFileSync(scriptUrl, 'utf8');
    assert.match(script, /lib\/deployment-args\.sh/);
    assert.match(script, /parse_deployment_args "\$@"/);
    assert.doesNotMatch(script, /\^\[a-z0-9\]\[a-z0-9-\]\{0,63\}\$/);

    const result = spawnSync('bash', [scriptUrl.pathname, '--deployment', '../private'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, filename);
    assert.match(result.stderr, /Invalid deployment ID/, filename);
  }
});

test('verifies mac updater manifests before uploading them', () => {
  const script = readFileSync(scriptPath, 'utf8');
  assert.match(script, /scripts\/mac-update-manifest\.ts/);
  const uploadFiles = script.slice(script.indexOf('upload_files()'), script.indexOf('\nmain()'));
  assert.ok(
    uploadFiles.indexOf('mac-update-manifest.ts') < uploadFiles.indexOf("upload_matching_files \"$pattern\""),
  );
});

test('publishes updater manifests after release artifacts', () => {
  const script = readFileSync(scriptPath, 'utf8');
  const uploadFiles = script.slice(script.indexOf('upload_files()'), script.indexOf('\nmain()'));

  assert.ok(
    uploadFiles.indexOf('for pattern in "${artifact_files[@]}"; do') <
      uploadFiles.indexOf('for pattern in "${manifest_files[@]}"; do'),
  );
});
