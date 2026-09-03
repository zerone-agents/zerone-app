import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb } from '../../lib/db';
import { MemoryStore } from '../../lib/memory/store';
import { GET } from '../../app/api/memory/projection/route';

let dataDir = '';
let projectionDir = '';

describe('workspace memory projection API', () => {
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-memory-projection-data-'));
    projectionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-memory-projection-view-'));
    process.env.ZERONE_DATA_DIR = dataDir;
    process.env.ZERONE_MEMORIES_DIR = projectionDir;
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(projectionDir, { recursive: true, force: true });
    delete process.env.ZERONE_DATA_DIR;
    delete process.env.ZERONE_MEMORIES_DIR;
  });

  it('returns a read-only workspace projection path for the toolbar preview', async () => {
    const workDir = path.join(dataDir, 'project');
    const store = new MemoryStore();
    const workspaceId = store.ensureWorkspace(workDir);
    store.create({ scope: 'workspace', workspaceId, content: 'Run pnpm test', importance: 75 }, { actor: 'ui', workspaceId });

    const { NextRequest } = await import('next/server');
    const response = await GET(new NextRequest(`http://localhost/api/memory/projection?workingDirectory=${encodeURIComponent(workDir)}`));
    const body = await response.json() as { workspacePath?: string };

    assert.equal(response.status, 200);
    assert.ok(body.workspacePath?.endsWith('.md'));
    assert.match(fs.readFileSync(body.workspacePath!, 'utf8'), /Run pnpm test/);
    assert.match(fs.readFileSync(body.workspacePath!, 'utf8'), /\(Importance: High\)/);
    assert.match(fs.readFileSync(body.workspacePath!, 'utf8'), /\[Updated: \d{4}-\d{2}-\d{2}\]/);
  });

  it('returns global and user Markdown projections for the memory page', async () => {
    const store = new MemoryStore();
    store.create({ scope: 'global', content: 'Global fact' }, { actor: 'ui' });
    store.create({ scope: 'user', content: 'User preference' }, { actor: 'ui' });
    const { NextRequest } = await import('next/server');

    const globalResponse = await GET(new NextRequest('http://localhost/api/memory/projection?scope=global'));
    const userResponse = await GET(new NextRequest('http://localhost/api/memory/projection?scope=user'));
    assert.match((await globalResponse.json() as { content: string }).content, /Global fact \(Importance: Medium\)/);
    assert.match((await userResponse.json() as { content: string }).content, /User preference/);
  });

  it('separates projected records with a horizontal rule instead of list markers', async () => {
    const store = new MemoryStore();
    store.create({ scope: 'global', content: 'First fact', importance: 50 }, { actor: 'ui' });
    store.create({ scope: 'global', content: 'Second fact', importance: 50 }, { actor: 'ui' });
    const { NextRequest } = await import('next/server');

    const response = await GET(new NextRequest('http://localhost/api/memory/projection?scope=global'));
    const content = (await response.json() as { content: string }).content;

    assert.match(content, /First fact \(Importance: Medium\)/);
    assert.match(content, /Second fact \(Importance: Medium\)/);
    assert.match(content, /\n\n---\n\n/);
    assert.doesNotMatch(content, /- First fact/);
  });

  it('localizes importance labels in page projections', async () => {
    const store = new MemoryStore();
    store.create({ scope: 'global', content: '偏好中文', importance: 75 }, { actor: 'ui' });
    const { NextRequest } = await import('next/server');

    const response = await GET(new NextRequest('http://localhost/api/memory/projection?scope=global&locale=zh'));

    assert.match((await response.json() as { content: string }).content, /偏好中文 （重要度：高） ［更新于：\d{4}-\d{2}-\d{2}］/);
  });
});
