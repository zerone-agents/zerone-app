import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const projectRoot = process.cwd();

test('Memory record rows show the localized updated date', () => {
  const component = fs.readFileSync(`${projectRoot}/src/components/memory/MemoryPageContent.tsx`, 'utf8');
  const english = fs.readFileSync(`${projectRoot}/src/i18n/en.ts`, 'utf8');
  const chinese = fs.readFileSync(`${projectRoot}/src/i18n/zh.ts`, 'utf8');

  assert.match(component, /t\('memory\.updatedAt'/);
  assert.match(component, /parseDBDate\(record\.updatedAt\)/);
  assert.match(english, /'memory\.updatedAt': 'Updated \{date\}'/);
  assert.match(chinese, /'memory\.updatedAt': '更新于 \{date\}'/);
});
