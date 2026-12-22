import { cp, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

const source = path.resolve('node_modules/pdfjs-dist');
const destination = path.resolve('public/vendor/pdfjs');
const assets = [
  ['LICENSE', 'LICENSE'],
  ['build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
  ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.legacy.min.mjs'],
  ['cmaps', 'cmaps'],
  ['standard_fonts', 'standard_fonts'],
  ['wasm', 'wasm'],
];

// Concurrent predev and prebuild runs must not unlink one another's files.
// Stage outside public so packaging never copies temporary files.
await mkdir(destination, { recursive: true });
const staging = await mkdtemp(path.resolve('.pdfjs-prepare-'));
try {
  for (const [from, to] of assets) {
    await cp(path.join(source, from), path.join(staging, to), { recursive: true });
  }
  await publish(staging, destination);
} finally {
  await rm(staging, { recursive: true, force: true });
}

async function publish(from, to) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const staged = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      await mkdir(target, { recursive: true });
      await publish(staged, target);
    } else {
      await rename(staged, target);
    }
  }
}
