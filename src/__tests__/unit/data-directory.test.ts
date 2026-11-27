import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve, join } from 'node:path';
import { resolveDataDirectory } from '../../lib/data-directory';

test('desktop and server retain one absolute data directory across different cwd values',()=>{
  const home=resolve('test-home'),desktop=resolve('desktop'),server=resolve('standalone');
  const path=resolveDataDirectory({ZERONE_DATA_DIR:'./isolated'},home,desktop);
  assert.equal(path,join(desktop,'isolated'));
  assert.equal(resolveDataDirectory({ZERONE_DATA_DIR:path},home,server),path);
  assert.equal(resolveDataDirectory({},home,server),join(home,'.zerone'));
});
