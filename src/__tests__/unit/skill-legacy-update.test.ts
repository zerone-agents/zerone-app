import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { POST as install } from '../../app/api/skills/install-cloud/route';
import { GET as installed } from '../../app/api/skills/installed/route';
import { GET as check } from '../../app/api/skills/check-installed/route';
import { UpdateAgentSkills } from '../../components/agents/UpdateAgentSkills';
import { MarketplacePlaceholder } from '../../components/skills/MarketplacePlaceholder';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate } from '../../i18n';
import { closeDb, getCloudSkill, getDb } from '../../lib/db';
import { checkAgentNeedsUpdate, updateAgentSkills } from '../../lib/remote-agents';
import type { RemoteAgent } from '../../types';

for (const source of ['agent', 'marketplace']) {
  test(source + ' keeps the original legacy directory until a confirmed, successful update', async t => {
    assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
    assert.equal(os.homedir(), process.env.HOME);
    const name = 'legacy-' + source;
    const dir = path.join(os.homedir(), '.zerone', 'skills', name);
    const file = path.join(dir, 'SKILL.md');
    fs.mkdirSync(dir, { recursive: true });
    const original = '---\nname: old-declaration\ndescription: Original\n---\nBody';
    fs.writeFileSync(file, original, { flag: 'wx' });
    fs.writeFileSync(path.join(dir, 'user.txt'), 'keep me', { flag: 'wx' });
    const meta = { name, type: source === 'agent' ? 'expert' : 'community', fileHash: 'v2',
      title: name, description: name, url: 'https://example.test/pkg.zip' };
    getDb().prepare('INSERT INTO cloud_skills (skill_name, file_hash, type) VALUES (?, ?, ?)').run(name, 'v1', meta.type);
    const agent = { config: { defaultSkills: [name] } } as RemoteAgent;
    const zip = new JSZip();
    zip.file('SKILL.md', '---\nname: new-declaration\ndescription: New\n---\nBody');
    const archive = await zip.generateAsync({ type: 'arraybuffer' });
    let approve = false;
    let confirmation = '';
    let replaceOnConfirm = false;
    let downloads = 0;
    let updated = false;
    let failure = true;
    let backup = '';
    const globals = { IS_REACT_ACT_ENVIRONMENT: true, window: {
      confirm: (message: string) => {
        confirmation = message;
        if (replaceOnConfirm) {
          fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name));
          fs.mkdirSync(dir);
          fs.writeFileSync(file, 'replacement', { flag: 'wx' });
        }
        return approve;
      },
      electronAPI: { agents: { fetch: async (url: string) => ({
        ok: true, data: { success: true, data: url === '/api/v1/skills' ? [meta] : meta },
      }) } },
    } };
    for (const [key, value] of Object.entries(globals)) {
      const originalValue = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => {
        if (originalValue) Object.defineProperty(globalThis, key, originalValue);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    // The marketplace fetches its inventory from an effect. Await the SDK
    // filesystem scan before interacting with the rendered update button.
    let inventory: Promise<Response> | undefined;
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      if (url === meta.url) {
        downloads++;
        return failure ? new Response(null, { status: 503 }) : new Response(archive);
      }
      const request = new NextRequest(new Request('http://localhost' + url, init));
      if (url.startsWith('/api/skills/check-installed')) return check(request);
      if (url === '/api/skills/installed') {
        inventory = installed();
        return inventory;
      }
      if (url === '/api/agents/add-skill-default') return Response.json({});
      if (url === '/api/skills/install-cloud') {
        const response = await install(request);
        if (response.ok && !backup) backup = (await response.clone().json()).backup;
        return response;
      }
      throw new Error(url);
    });
    const automatic = () => install(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ ...meta, automatic: true }),
    }));
    assert.equal((await automatic()).status, 409);
    assert.ok(await checkAgentNeedsUpdate(agent));
    const done = () => { updated = true; };
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(createElement(I18nContext.Provider, {
        value: { locale: 'zh', setLocale: () => {}, t: (key, params) => translate('zh', key, params) },
      }, source === 'agent' ? createElement(UpdateAgentSkills, { agent, onUpdated: done })
        : createElement(MarketplacePlaceholder, { onInstalled: done })));
    });
    if (source === 'marketplace') {
      assert.ok(inventory);
      await act(async () => { await inventory; });
    }
    const click = () => act(async () => { await root.root.findByType('button').props.onClick(); });
    try {
      await click();
      assert.ok(confirmation.includes(dir));
      assert.equal(downloads, 0);
      assert.ok(!updated);
      approve = true;
      replaceOnConfirm = true;
      await click();
      assert.equal(downloads, 0);
      assert.ok(!updated);
      assert.ok(JSON.stringify(root.toJSON()).includes(translate('zh', 'agents.skills.restoreConflict')));
      assert.equal(fs.readFileSync(file, 'utf8'), 'replacement');
      fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name + '-replacement'));
      fs.renameSync(path.join(process.env.ZERONE_DATA_DIR!, name), dir);
      replaceOnConfirm = false;
      await click();
      assert.ok(!updated);
      assert.ok(JSON.stringify(root.toJSON()).includes(translate('zh',
        source === 'agent' ? 'agents.skills.updateFailed' : 'skills.installFailed')));
      assert.equal(fs.readFileSync(file, 'utf8'), original);
      assert.equal(getCloudSkill(name)?.fileHash, 'v1');
      failure = false;
      await click();
      assert.ok(updated);
      assert.equal(downloads, 2);
      assert.match(fs.readFileSync(file, 'utf8'), /new-declaration/);
      assert.equal(fs.readFileSync(path.join(backup, 'SKILL.md'), 'utf8'), original);
      assert.equal(fs.readFileSync(path.join(backup, 'user.txt'), 'utf8'), 'keep me');
      closeDb();
      assert.ok(getCloudSkill(name)?.installationId);
      assert.equal(getCloudSkill(name)?.fileHash, 'v2');
      assert.equal(await checkAgentNeedsUpdate(agent), false);
      meta.fileHash = 'v3';
      assert.equal((await automatic()).status, 200);
      assert.equal(getCloudSkill(name)?.fileHash, 'v3');
      fs.renameSync(file, path.join(process.env.ZERONE_DATA_DIR!, name + '-missing.md'));
      assert.equal(await checkAgentNeedsUpdate(agent), true);
      const failures = await updateAgentSkills(agent, () => false);
      assert.deepEqual(failures, []);
      assert.match(fs.readFileSync(file, 'utf8'), /new-declaration/);
      assert.equal(await checkAgentNeedsUpdate(agent), false);
      assert.equal(fs.readFileSync(path.join(backup, 'user.txt'), 'utf8'), 'keep me');
    } finally {
      await act(async () => { root.unmount(); });
    }
  });
}
