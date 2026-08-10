import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_USER_AGENTS_MD,
  ensureUserAgentsMd,
  getUserAgentsMdPath,
  MAX_USER_AGENTS_MD_BYTES,
  readUserAgentsMd,
  writeUserAgentsMd,
} from '../../lib/personalization';

describe('personalization storage', () => {
  it('creates and reads the default AGENTS.md when the file does not exist', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-personalization-'));
    const filePath = getUserAgentsMdPath(homeDir);

    assert.equal(ensureUserAgentsMd(homeDir), filePath);
    assert.equal(fs.readFileSync(filePath, 'utf-8'), DEFAULT_USER_AGENTS_MD);
    assert.equal(readUserAgentsMd(homeDir), DEFAULT_USER_AGENTS_MD);
  });

  it('writes and reads the user-level AGENTS.md', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-personalization-'));
    const content = '# Personal instructions\n\nUse concise answers.\n';

    writeUserAgentsMd(content, homeDir);

    assert.equal(getUserAgentsMdPath(homeDir), path.join(homeDir, '.agents', 'AGENTS.md'));
    assert.equal(readUserAgentsMd(homeDir), content);
  });

  it('initializes an existing empty AGENTS.md with the default content', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-personalization-'));
    const filePath = getUserAgentsMdPath(homeDir);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, '', 'utf-8');

    assert.equal(ensureUserAgentsMd(homeDir), filePath);
    assert.equal(fs.readFileSync(filePath, 'utf-8'), DEFAULT_USER_AGENTS_MD);
  });

  it('rejects content above the SDK AGENTS.md size limit', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-personalization-'));
    assert.throws(
      () => writeUserAgentsMd('x'.repeat(MAX_USER_AGENTS_MD_BYTES + 1), homeDir),
      /32 KiB/,
    );
  });
});
