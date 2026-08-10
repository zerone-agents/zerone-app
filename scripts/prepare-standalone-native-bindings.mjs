import { copyBetterSqlite3Prebuilds } from './copy-better-sqlite3-prebuilds.mjs';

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
