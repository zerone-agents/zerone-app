import path from 'node:path';

export function isPathSafe(basePath: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(basePath);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget.startsWith(resolvedBase + path.sep) || resolvedTarget === resolvedBase;
}

/** Check whether a path resolves to a filesystem root, such as `/` or `C:\\`. */
export function isRootPath(filePath: string): boolean {
  const resolvedPath = path.resolve(filePath);
  return resolvedPath === path.parse(resolvedPath).root;
}
