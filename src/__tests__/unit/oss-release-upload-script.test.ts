import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const scriptPath = new URL('../../../scripts/upload-to-oss.sh', import.meta.url);

test('uploads updater manifests to OSS and verifies their public URLs', () => {
  assert.equal(existsSync(scriptPath), true);
  const script = readFileSync(scriptPath, 'utf8');

  assert.match(script, /OSS_BUCKET="\$\{OSS_BUCKET:-zerone-agent\}"/);
  assert.match(script, /OSS_REGION="\$\{OSS_REGION:-cn-hangzhou\}"/);
  assert.match(script, /OSS_ENDPOINT="\$\{OSS_ENDPOINT:-oss-cn-hangzhou-internal\.aliyuncs\.com\}"/);
  assert.match(script, /CDN_DOMAIN="\$\{CDN_DOMAIN:-zerone-agent\.oss-accelerate\.aliyuncs\.com\}"/);
  assert.match(script, /ossutil cp -f/);
  assert.match(script, /oss:\/\/\$OSS_BUCKET\/\$OSS_PATH\//);
  assert.match(script, /latest-mac\.yml/);
  assert.match(script, /curl --fail --silent --show-error/);
});
