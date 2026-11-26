import path from 'node:path';
import type { ScopedFileOpener } from './preview-posix-read';

/** Resolve only the bundled production binary; never fall back to unscoped reads. */
export function loadPreviewNativeBinding(
  runtimeRoot: string = process.cwd(),
  platform: NodeJS.Platform = process.platform,
  load?: (file: string) => unknown,
): ScopedFileOpener {
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') throw new Error('Scoped preview is unsupported on this platform');
  const file = path.join(runtimeRoot, 'native', 'build', 'Release', 'preview_scoped.node');
  let binding: unknown;
  try {
    const requireNative = load ?? process.getBuiltinModule('module').createRequire(path.join(runtimeRoot, 'package.json'));
    binding = requireNative(file);
  } catch {
    throw new Error('Scoped preview native binding could not be loaded');
  }
  const required: (keyof ScopedFileOpener)[] = ['openScoped', 'openScopedWrite', 'copyMetadata', 'openScopedDirectory', 'openChild', 'replaceChild', 'removeStagedChild'];
  if (!binding || typeof binding !== 'object' || required.some(name => typeof (binding as Partial<ScopedFileOpener>)[name] !== 'function')) {
    throw new Error('Invalid scoped preview native binding');
  }
  return binding as ScopedFileOpener;
}
