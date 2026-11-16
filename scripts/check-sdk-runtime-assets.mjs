import fs from 'node:fs';
import path from 'node:path';

// Tool descriptions are read from disk by the SDK at runtime, including during
// instrumentation startup. Next's tracer does not always discover these files.
export function missingSdkRuntimeAssets(projectRoot, standaloneOutput) {
  const relativeTools = path.join('node_modules', '@zerone-agent', 'agent-sdk', 'dist', 'tools');
  const sourceTools = path.join(projectRoot, relativeTools);
  const names = fs.readdirSync(sourceTools).filter((name) => name.endsWith('.txt'));
  if (names.length === 0) throw new Error('No SDK tool description assets found');
  return names.flatMap((name) => {
    const relative = path.join(relativeTools, name);
    const target = path.join(standaloneOutput, relative);
    if (!fs.existsSync(target) || !fs.readFileSync(target).equals(fs.readFileSync(path.join(sourceTools, name)))) {
      return [relative];
    }
    return [];
  });
}
