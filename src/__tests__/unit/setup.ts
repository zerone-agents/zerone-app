import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setSkillTrashHandlerForTests } from '../../lib/skill-trash';
import { installTestDataDir } from './test-data-dir';

const cleanupTestDataDir = installTestDataDir();
const testTrashRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-unit-trash-'));

// Unit tests run outside Electron. Emulate shell.trashItem by moving the
// target out of its skill directory; tests can override this seam per case.
setSkillTrashHandlerForTests(async (targetPath) => {
  fs.mkdirSync(testTrashRoot, { recursive: true });
  fs.renameSync(targetPath, path.join(testTrashRoot, randomUUID()));
});

process.on('exit', () => {
  cleanupTestDataDir();
  try { fs.rmSync(testTrashRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});
