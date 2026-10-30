import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import vectors from '../fixtures/sync-v2-vectors.json';
import { canonicalize, parseStrictJSON, parseEnvelope, digestEnvelope } from '../../lib/sync/v2/protocol';

for(const vector of vectors.accept) {
  if(vector.name==='replace-unicode-escapes') {
    test.todo('Hub acceptance: replace-unicode-escapes (upstream raw contains invalid JSON escape \\^G; byte-identical fixture retained)');
    test('invalid upstream Unicode raw is rejected; U+0007 correction matches its independent digest',()=>{
      assert.throws(()=>parseEnvelope(vector.raw));
      assert.equal(digestEnvelope(parseEnvelope(vector.raw.replace('\\^G','\\u0007'))),vector.digest);
    });
    continue;
  }
  test(`Hub acceptance: ${vector.name}`,()=>{
  const envelope=parseEnvelope(vector.raw);
  assert.equal(envelope.version,vector.version);
  assert.equal(digestEnvelope(envelope),vector.digest);
  });
}
for(const vector of vectors.reject) test(`Hub rejection: ${vector.name}`,()=>{
  assert.throws(()=>parseEnvelope(vector.raw));
});
for(const vector of vectors.rfc8785) test(`JCS reference: ${vector.name}`,()=>{
  assert.equal(createHash('sha256').update(canonicalize(JSON.parse(vector.input))).digest('hex'),vector.sha256);
});
test('strict decoding rejects duplicate escaped keys, lone surrogates and non-finite numbers',()=>{
  for(const raw of ['{"x":1,"\\u0078":2}','{"x":"\\ud800"}','{"x":1e999}'])assert.throws(()=>parseStrictJSON(raw));
  assert.throws(()=>canonicalize({x:Infinity}));
  assert.throws(()=>canonicalize({x:'\ud800'}));
});

test('canonical JSON preserves numeric key order, normalizes negative zero and rejects invalid UTF-8', () => {
  assert.equal(canonicalize(parseStrictJSON('{"2":-0,"10":1,"emoji":"😀"}')), '{"10":1,"2":0,"emoji":"😀"}');
  assert.throws(() => parseStrictJSON(new Uint8Array([0x22, 0xc3, 0x28, 0x22])));
  for (const raw of ['[1,]', '{"x":1,}', '01', 'true false', '"line\nline"']) {
    assert.throws(() => parseStrictJSON(raw), raw);
  }
  assert.equal(canonicalize(parseStrictJSON('{"__proto__":{"safe":true}}')), '{"__proto__":{"safe":true}}');
});
