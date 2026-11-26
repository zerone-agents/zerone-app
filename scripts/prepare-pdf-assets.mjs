import { cp, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';

const source = path.resolve('node_modules/pdfjs-dist');
const destination = path.resolve('public/vendor/pdfjs');
await mkdir(destination, { recursive: true });
await copyFile(path.join(source, 'LICENSE'), path.join(destination, 'LICENSE'));
await copyFile(path.join(source, 'build/pdf.worker.min.mjs'), path.join(destination, 'pdf.worker.min.mjs'));
await copyFile(path.join(source, 'legacy/build/pdf.worker.min.mjs'), path.join(destination, 'pdf.worker.legacy.min.mjs'));
for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
  await cp(path.join(source, directory), path.join(destination, directory), { recursive: true });
}
