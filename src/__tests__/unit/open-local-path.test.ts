import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parentLocalPath, relativeLocalPath } from '../../lib/open-local-path';

test('keeps filesystem roots when resolving a file manager parent', () => {
  assert.equal(parentLocalPath('/file.txt'), '/');
  assert.equal(parentLocalPath('C:\\file.txt'), 'C:\\');
  assert.equal(parentLocalPath('C:/file.txt'), 'C:/');
  assert.equal(parentLocalPath('/work/docs/file.txt'), '/work/docs');
});

test('relative display paths require a directory boundary', () => {
  assert.equal(relativeLocalPath('/work/project/file', '/work/project'), 'file');
  assert.equal(relativeLocalPath('/work/project-other/file', '/work/project'), '/work/project-other/file');
  assert.equal(relativeLocalPath('C:\\work\\file', 'C:\\work\\'), 'file');
  assert.equal(relativeLocalPath('/file', '/'), 'file');
});
