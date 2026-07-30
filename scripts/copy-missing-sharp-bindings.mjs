import fs from 'node:fs';
import path from 'node:path';

export function copyMissingSharpBindings(rootModules, standaloneModules) {
  if (!fs.existsSync(path.join(standaloneModules, '@img'))) return;

  const imgDirs = fs.readdirSync(path.join(standaloneModules, '@img'));
  for (const dir of imgDirs) {
    const standaloneLib = path.join(standaloneModules, '@img', dir, 'lib');
    const rootLib = path.join(rootModules, '@img', dir, 'lib');

    if (!fs.existsSync(rootLib)) continue;
    fs.mkdirSync(standaloneLib, { recursive: true });

    const rootFiles = fs.readdirSync(rootLib);
    for (const file of rootFiles) {
      const srcFile = path.join(rootLib, file);
      const destFile = path.join(standaloneLib, file);
      if (!fs.existsSync(destFile)) {
        fs.cpSync(srcFile, destFile, { recursive: true });
        console.log(`[sharp] Copied missing native file: @img/${dir}/lib/${file}`);
      }
    }
  }
}
