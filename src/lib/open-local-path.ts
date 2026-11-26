'use client';

/** Open a file or directory through the desktop bridge, with the web fallback. */
export function openLocalPath(filePath: string): void {
  if (window.electronAPI?.shell?.openPath) {
    void window.electronAPI.shell.openPath(filePath);
  } else {
    void fetch('/api/files/open', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: filePath }),
    }).catch(() => {});
  }
}

export function parentLocalPath(filePath: string): string {
  const lastSeparator = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (lastSeparator === 2 && /^[a-z]:[\\/]/i.test(filePath)) return filePath.slice(0, 3);
  if (lastSeparator === 0) return filePath[0];
  return lastSeparator >= 0 ? filePath.substring(0, lastSeparator) || filePath : filePath;
}

/** Return a relative display path only for a true directory descendant. */
export function relativeLocalPath(filePath: string, directory?: string): string {
  if (!directory) return filePath;
  const normalizedFile = filePath.replace(/\\/g, '/');
  const normalizedDirectory = directory.replace(/\\/g, '/').replace(/\/+$/, '');
  const prefix = `${normalizedDirectory}/`;
  if (!normalizedFile.startsWith(prefix)) return filePath;
  return filePath.slice(prefix.length);
}
