import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const ignoredDirectories = new Set([
  '.git',
  '.next',
  'dist-electron',
  'node_modules',
  'playwright-report',
  'release',
  'test-results',
]);
const retiredPattern = new RegExp(['yi', '-?', 'one'].join(''), 'i');
const findings = [];

function visit(relativePath) {
  const absolutePath = path.join(root, relativePath);
  const stat = fs.lstatSync(absolutePath);

  if (stat.isDirectory()) {
    if (ignoredDirectories.has(path.basename(relativePath))) return;
    for (const entry of fs.readdirSync(absolutePath)) {
      visit(path.join(relativePath, entry));
    }
    return;
  }

  if (!stat.isFile()) return;
  if (retiredPattern.test(relativePath)) findings.push(`${relativePath}: path`);

  const content = fs.readFileSync(absolutePath);
  if (content.includes(0)) return;
  const text = content.toString('utf8');
  if (retiredPattern.test(text)) findings.push(`${relativePath}: content`);
}

for (const entry of fs.readdirSync(root)) visit(entry);

if (findings.length > 0) {
  console.error(findings.join('\n'));
  process.exit(1);
}

console.log('Brand audit passed: Zerone-only working tree.');
