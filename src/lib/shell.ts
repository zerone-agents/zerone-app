export async function openExternal(url: string): Promise<void> {
  if (typeof window !== 'undefined' && window.electronAPI?.shell?.openExternal) {
    await window.electronAPI.shell.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}