import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pruneInstrumentationTrace } from '../../../scripts/prune-instrumentation-trace.mjs';

test('instrumentation packaging excludes repository assets but keeps runtime dependencies and other traces', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-policy-'));
  try {
    const server = join(root,'.next','server');
    const standalone = join(root,'.next','standalone');
    mkdirSync(server,{recursive:true});
    const entries = ['docs/guide.md','src/main.ts','AGENTS.md','.git/objects/pack/pack-test.pack','node_modules/sdk/index.js','public/icon.svg'];
    for (const entry of entries) {
      const file = join(standalone,entry);
      mkdirSync(join(file,'..'),{recursive:true});
      writeFileSync(file,'asset');
    }
    const trace = join(server,'instrumentation.js.nft.json');
    writeFileSync(trace,JSON.stringify({version:1,files:entries.map(entry=>`../../${entry}`)}));
    writeFileSync(join(server,'route.js.nft.json'),'unchanged');
    assert.equal(pruneInstrumentationTrace(root),4);
    assert.deepEqual(JSON.parse(readFileSync(trace,'utf8')).files,['../../node_modules/sdk/index.js','../../public/icon.svg']);
    for(const entry of entries.slice(0,4)) assert.equal(existsSync(join(standalone,entry)),false);
    for(const entry of entries.slice(4)) assert.equal(readFileSync(join(standalone,entry),'utf8'),'asset');
    assert.equal(readFileSync(join(server,'route.js.nft.json'),'utf8'),'unchanged');
    assert.equal(pruneInstrumentationTrace(root),0);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('instrumentation cleanup cannot follow a copied directory symlink into original data', () => {
  const root=mkdtempSync(join(tmpdir(),'trace-symlink-'));
  try {
    const server=join(root,'.next','server');
    const standalone=join(root,'.next','standalone');
    const original=join(root,'original');
    mkdirSync(server,{recursive:true});mkdirSync(standalone,{recursive:true});mkdirSync(original);
    writeFileSync(join(original,'guide.md'),'preserve');
    symlinkSync(original,join(standalone,'docs'),'junction');
    writeFileSync(join(server,'instrumentation.js.nft.json'),JSON.stringify({version:1,files:['../../docs/guide.md']}));
    assert.throws(()=>pruneInstrumentationTrace(root),/external directory symlink/);
    assert.equal(readFileSync(join(original,'guide.md'),'utf8'),'preserve');
  } finally {rmSync(root,{recursive:true,force:true});}
});
