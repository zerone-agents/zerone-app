import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(
  path.resolve(process.cwd(), 'src/components/chat/FileAttachmentDisplay.tsx'),
  'utf8',
);

test('uses the React 19 compatible image preview implementation', () => {
  assert.match(source, /import \{ Image \} from 'antd';/);
  assert.doesNotMatch(source, /import \{ Image \} from '@lobehub\/ui';/);
  assert.match(source, /<Image\.PreviewGroup/);
});
