import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const retiredPattern = new RegExp(['yi', '-?', 'one'].join(''), 'i');
const findings = [];

const trackedPaths = execFileSync('git', ['ls-files', '-z'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 10 * 1024 * 1024,
}).split('\0').filter(Boolean);

for (const relativePath of trackedPaths) {
  if (retiredPattern.test(relativePath)) findings.push(`${relativePath}: path`);

  const absolutePath = path.join(root, relativePath);
  if (!fs.existsSync(absolutePath)) continue;
  const stat = fs.lstatSync(absolutePath);
  if (!stat.isFile()) continue;

  const content = fs.readFileSync(absolutePath);
  if (content.includes(0)) continue;
  const text = content.toString('utf8');
  if (retiredPattern.test(text)) findings.push(`${relativePath}: content`);
}

if (findings.length > 0) {
  console.error(findings.join('\n'));
  process.exit(1);
}

console.log('Brand audit passed: Zerone-only working tree.');
