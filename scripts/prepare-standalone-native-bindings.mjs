import { copyBetterSqlite3Prebuilds } from './copy-better-sqlite3-prebuilds.mjs';
import { ensureStandaloneDeps } from './ensure-standalone-deps.mjs';

const copiedPackageCount = copyBetterSqlite3Prebuilds(
  'node_modules',
  '.next/standalone',
);

if (copiedPackageCount === 0) {
  throw new Error('No better-sqlite3 package found in the standalone output');
}

console.log(
  `[better-sqlite3] Prepared native prebuilds in ${copiedPackageCount} standalone package(s)`,
);

const depResult = ensureStandaloneDeps(process.cwd(), '.next/standalone');
console.log(
  `[standalone-deps] Checked ${depResult.packages} package(s), copied ${depResult.copiedFiles} missing file(s)`,
);
