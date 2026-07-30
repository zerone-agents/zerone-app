import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { copyMissingSharpBindings } from '../../../scripts/copy-missing-sharp-bindings.mjs';

test('copies nested sharp native binding directories into standalone output', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-sharp-bindings-'));
  const rootModules = path.join(tempRoot, 'root-modules');
  const standaloneModules = path.join(tempRoot, 'standalone-modules');
  const packageName = 'sharp-libvips-darwin-arm64';
  const sourceLib = path.join(rootModules, '@img', packageName, 'lib');
  const destinationLib = path.join(standaloneModules, '@img', packageName, 'lib');

  try {
    fs.mkdirSync(path.join(sourceLib, 'glib-2.0'), { recursive: true });
    fs.writeFileSync(path.join(sourceLib, 'glib-2.0', 'gio-querymodules'), 'native-data');
    fs.mkdirSync(destinationLib, { recursive: true });

    copyMissingSharpBindings(rootModules, standaloneModules);

    assert.equal(
      fs.readFileSync(path.join(destinationLib, 'glib-2.0', 'gio-querymodules'), 'utf8'),
      'native-data',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
