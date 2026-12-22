import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { missingSdkRuntimeAssets } from './check-sdk-runtime-assets.mjs';

const projectRoot = fs.realpathSync(process.cwd());
const serverOutput = path.join(projectRoot, '.next', 'server');
const standaloneOutput = path.join(projectRoot, '.next', 'standalone');
const docsRoot = path.join(projectRoot, 'docs') + path.sep;
const sourceRoot = path.join(projectRoot, 'src') + path.sep;
const gitRoot = path.join(projectRoot, '.git') + path.sep;
const standaloneGitMetadata = path.join(standaloneOutput, '.git');
const maxTracedSourceFiles = 20;
const requiredStandaloneFiles = [
  'node_modules/next/dist/build/output/log.js',
  'node_modules/next/dist/server/next.js',
  'node_modules/ws/package.json',
  'node_modules/@zerone-agent/agent-sdk/package.json',
];
const requiredBetterSqlite3Prebuilds = [
  'darwin-arm64.node',
  'darwin-x64.node',
  'win32-x64.node',
];
const forbiddenFiles = new Set([
  path.join(projectRoot, 'AGENTS.md'),
  path.join(projectRoot, 'ARCHITECTURE.md'),
  path.join(projectRoot, 'CONTEXT.md'),
  path.join(projectRoot, 'next.config.ts'),
]);

function collectNftManifests(directory, manifests = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectNftManifests(entryPath, manifests);
    } else if (entryPath.endsWith('.nft.json')) {
      manifests.push(entryPath);
    }
  }
  return manifests;
}

if (!fs.existsSync(serverOutput)) {
  console.error('[nft-trace] Missing .next/server output. Run the production build first.');
  process.exit(1);
}

const violations = [];
const missingRuntimeFiles = requiredStandaloneFiles.filter(
  (file) => !fs.existsSync(path.join(standaloneOutput, file)),
);
missingRuntimeFiles.push(...missingSdkRuntimeAssets(projectRoot, standaloneOutput));

const standaloneSqlitePackages = [
  path.join(standaloneOutput, 'node_modules'),
  path.join(standaloneOutput, '.next', 'node_modules'),
].flatMap((modulesRoot) => {
  if (!fs.existsSync(modulesRoot)) return [];
  return fs.readdirSync(modulesRoot)
    .filter((entry) => entry.startsWith('better-sqlite3'))
    .map((entry) => path.join(modulesRoot, entry))
    .filter((packageDir) => fs.existsSync(path.join(packageDir, 'lib', 'binding.js')));
});

for (const packageDir of standaloneSqlitePackages) {
  for (const prebuild of requiredBetterSqlite3Prebuilds) {
    const bindingPath = path.join(packageDir, 'prebuilds', prebuild);
    if (!fs.existsSync(bindingPath)) {
      missingRuntimeFiles.push(path.relative(standaloneOutput, bindingPath));
    }
  }
}

if (standaloneSqlitePackages.length === 0) {
  missingRuntimeFiles.push('better-sqlite3 package directory');
}
if (missingRuntimeFiles.length > 0) {
  console.error(
    `[nft-trace] Standalone output is missing required runtime files:\n${missingRuntimeFiles.join('\n')}`,
  );
  process.exit(1);
}

if (fs.existsSync(standaloneGitMetadata)) {
  console.error('[nft-trace] Standalone output contains repository .git metadata.');
  process.exit(1);
}

for (const manifestPath of collectNftManifests(serverOutput)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const tracedFiles = Array.isArray(manifest.files) ? manifest.files : [];
  const absoluteFiles = tracedFiles.map((file) => path.resolve(path.dirname(manifestPath), file));
  const forbidden = absoluteFiles.filter(
    (file) => forbiddenFiles.has(file) || file.startsWith(docsRoot) || file.startsWith(gitRoot),
  );
  const tracedSourceFiles = absoluteFiles.filter((file) => file.startsWith(sourceRoot));
  if (tracedSourceFiles.length > maxTracedSourceFiles) {
    forbidden.push(...tracedSourceFiles);
  }

  if (forbidden.length > 0) {
    violations.push({
      manifest: path.relative(projectRoot, manifestPath),
      files: forbidden.slice(0, 5).map((file) => path.relative(projectRoot, file)),
    });
  }
}

if (violations.length > 0) {
  console.error(
    `[nft-trace] ${violations.length} manifest(s) include repository-only files:\n${JSON.stringify(violations.slice(0, 10), null, 2)}`,
  );
  process.exit(1);
}

console.log('[nft-trace] Standalone manifests exclude repository-only files.');
