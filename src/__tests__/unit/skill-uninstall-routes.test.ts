import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { sortPages } from 'next/dist/shared/lib/router/utils/sortable-routes';
import { getRouteMatcher } from 'next/dist/shared/lib/router/utils/route-matcher';
import { getRouteRegex } from 'next/dist/shared/lib/router/utils/route-regex';
import { isSkillUninstallPreview, skillUninstallUrl } from '../../lib/skill-uninstall';

const apiDir = path.join(process.cwd(), 'src/app/api/skills');
const paths = sortPages(fs.readdirSync(apiDir, { recursive: true, encoding: 'utf8' })
  .filter(file => path.basename(file) === 'route.ts')
  .map(file => path.posix.join('/api/skills', ...path.dirname(file).split(path.sep))));

async function dispatch(url: string, method: 'GET' | 'DELETE') {
  const request = new NextRequest('http://localhost' + url, { method });
  for (const route of paths) {
    const params = getRouteMatcher(getRouteRegex(route))(request.nextUrl.pathname);
    if (!params) continue;
    assert.equal(route, '/api/skills/[name]/uninstall');
    const handlers = await import('../../app/api/skills/[name]/uninstall/route');
    return handlers[method](request, { params: Promise.resolve({ name: String(params.name) }) });
  }
  assert.fail('No route matched ' + url);
}

for (const name of ['installed', 'install-cloud', 'check-installed', 'ordinary']) {
  test('uninstall preview and confirmation route for ' + name, async () => {
    assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
    assert.equal(os.homedir(), process.env.HOME);
    const dir = path.join(os.homedir(), '.agents', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test\n---\nBody`, { flag: 'wx' });
    const preview = await (await dispatch(skillUninstallUrl(name), 'GET')).json();
    assert.ok(isSkillUninstallPreview(preview));
    assert.equal(preview.directory, dir);
    const response = await dispatch(skillUninstallUrl(name, preview.targetId), 'DELETE');
    assert.equal(response.status, 200);
    assert.ok(!fs.existsSync(dir));
  });
}

test('rejects unrelated 200 responses and malformed uninstall previews', () => {
  for (const value of [null, { skills: [] }, { targetId: 'id', directory: '/tmp' },
    { targetId: 'id', directory: '', agents: [] }, { targetId: '', directory: '/tmp', agents: [] },
    { targetId: 'id', directory: '/tmp', agents: [42] }]) {
    assert.equal(isSkillUninstallPreview(value), false);
  }
});
