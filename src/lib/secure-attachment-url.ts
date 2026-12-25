/** The session ID selects server-owned scope; the client cannot grant a directory. */
export function secureAttachmentUrl(sessionId: string, filePath: string): string | undefined {
  if (!sessionId || !filePath) return undefined;
  return `/api/files/secure-attachment?${new URLSearchParams({ session: sessionId, path: filePath })}`;
}

/** Preserve the file-tree mention fallback without acting on an obsolete session. */
export async function attachSecureFileOrMention(
  read: () => Promise<File | undefined>,
  isCurrent: () => boolean,
  attach: (file: File) => void,
  mention: () => void,
): Promise<void> {
  try {
    const file = await read();
    if (!isCurrent()) return;
    if (file) attach(file);
    else mention();
  } catch {
    if (isCurrent()) mention();
  }
}

/** Ignore pending reads when the user has switched to a different session. */
export async function readSecureSessionAttachment(sessionId: string, filePath: string, isCurrent: () => boolean, maxBytes?: number, signal?: AbortSignal): Promise<File | undefined> {
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new RangeError('Invalid attachment size limit');
  const url = secureAttachmentUrl(sessionId, filePath);
  if (!url) return undefined;
  const response = await fetch(url, { signal });
  if (!isCurrent()) { await response.body?.cancel().catch(() => {}); return undefined; }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Attachment unavailable');
  }
  let blob: Blob;
  if (maxBytes === undefined) {
    blob = await response.blob();
  } else {
    if (!response.body) return undefined;
    const reader = response.body.getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (!isCurrent() || size > maxBytes) { await reader.cancel().catch(() => {}); return undefined; }
        parts.push(Uint8Array.from(value));
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally { reader.releaseLock(); }
    blob = new Blob(parts);
  }
  if (!isCurrent()) return undefined;
  const name = filePath.split(/[\\/]/).pop() || 'file';
  return new File([blob], name, { type: response.headers.get('content-type') || 'application/octet-stream' });
}

/** Use the same session scope for rejected drafts and history restores. */
export async function readStoredAttachment(sessionId: string, filePath: string, file: { name: string; type: string },
  workingDirectory?: string, signal?: AbortSignal): Promise<File | undefined> {
  let data: Blob;
  if (process.env.NEXT_PUBLIC_UNIFIED_PREVIEW === '1') {
    const result = await readSecureSessionAttachment(sessionId, filePath, () => !signal?.aborted, undefined, signal);
    if (!result) return;
    data = result;
  } else {
    const params = new URLSearchParams({ path: filePath });
    if (workingDirectory) params.set('baseDir', workingDirectory);
    const response = await fetch('/api/files/raw?' + params, { signal });
    if (!response.ok) return;
    data = await response.blob();
  }
  if (!signal?.aborted) return new File([data], file.name, { type: file.type || data.type });
}
