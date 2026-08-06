import fs from 'fs';
import path from 'path';

function log(message) {
  console.log(`[postinstall] ${message}`);
}

function patchLobehubMermaidSecurityLevel() {
  const filePath = 'node_modules/@lobehub/ui/es/hooks/useMermaid.mjs';

  if (!fs.existsSync(filePath)) {
    log('@lobehub/ui not found, skipping mermaid patch');
    return;
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const original = 'securityLevel = "strict"';
  const patched = 'securityLevel = "loose"';

  if (content.includes(patched)) {
    log('✓ mermaid securityLevel already patched');
    return;
  }

  if (!content.includes(original)) {
    log('⚠ mermaid securityLevel pattern not found, skipping');
    return;
  }

  fs.writeFileSync(filePath, content.replace(original, patched), 'utf-8');
  log('✓ Patched @lobehub/ui mermaid securityLevel: strict → loose');
}

function patchLobehubStreamAnimation() {
  const packageRoot = 'node_modules/@lobehub/ui';
  const patchRoot = 'patches/lobehub-ui-5.23.1';
  const packageJsonPath = path.join(packageRoot, 'package.json');

  if (!fs.existsSync(packageJsonPath)) {
    log('@lobehub/ui not found, skipping stream animation patch');
    return;
  }

  const { version } = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
  if (version !== '5.23.1') {
    log(`@lobehub/ui ${version} is not supported by the stream animation patch, skipping`);
    return;
  }

  for (const relativePath of [
    'es/Image/components/usePreview.mjs',
    'es/Image/components/usePreviewGroup.mjs',
    'es/Markdown/Markdown.mjs',
    'es/Markdown/type.d.mts',
    'es/Markdown/SyntaxMarkdown/StreamdownRender.mjs',
    'es/Markdown/plugins/rehypeStreamAnimated.mjs',
    'es/Markdown/plugins/rehypeKatexDir.mjs',
  ]) {
    const sourcePath = path.join(patchRoot, relativePath);
    const targetPath = path.join(packageRoot, relativePath);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Missing LobeUI stream animation patch file: ${sourcePath}`);
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const content = fs.readFileSync(sourcePath, 'utf-8')
      .replaceAll(/\.\.\/\.\.\/node_modules\/\.pnpm\/unist-util-visit@[^/]+\/node_modules\/unist-util-visit\/lib\/index\.mjs/g, 'unist-util-visit')
      .replaceAll(/\.\.\/\.\.\/node_modules\/\.pnpm\/unist-util-visit-parents@[^/]+\/node_modules\/unist-util-visit-parents\/lib\/index\.mjs/g, 'unist-util-visit-parents');
    fs.writeFileSync(targetPath, content, 'utf-8');
  }

  log('✓ Applied @lobehub/ui stream animation patch');
}

// ── Main ──

async function main() {
  log('Running postinstall tasks...');

  try {
    patchLobehubMermaidSecurityLevel();
    patchLobehubStreamAnimation();
    log('All tasks completed');
  } catch (err) {
    console.error('[postinstall] Error:', err.message);
    process.exit(1);
  }
}

main();
