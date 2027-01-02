import { copyBetterSqlite3Prebuilds } from './copy-better-sqlite3-prebuilds.mjs';
import { copyMissingSharpBindings } from './copy-missing-sharp-bindings.mjs';
import { ensureStandaloneDeps, remapStandaloneHashedEntries } from './ensure-standalone-deps.mjs';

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

// Copy missing @img/sharp-* native bindings (including Windows DLLs) before
// check:standalone-loads runs inside `npm run build`.
copyMissingSharpBindings('node_modules', '.next/standalone/node_modules');

const depResult = ensureStandaloneDeps(process.cwd(), '.next/standalone');
console.log(
  `[standalone-deps] Checked ${depResult.packages} package(s), copied ${depResult.copiedFiles} missing file(s)`,
);

const remappedCount = remapStandaloneHashedEntries(process.cwd(), '.next/standalone');
if (remappedCount > 0) {
  console.log(`[standalone-deps] Remapped ${remappedCount} hashed entry link(s) inside standalone`);
}
