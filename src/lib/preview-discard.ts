/** Returns whether a navigation may discard an editor draft. */
export function confirmPreviewDiscard(dirty: boolean, confirm: () => boolean): boolean {
  return !dirty || confirm();
}

interface PreviewTarget { path: string | null; mode: string; revision: string | null }

export function mayChangePreview(current: PreviewTarget, next: PreviewTarget, guard: (() => boolean) | null): boolean {
  const changed = current.path !== next.path || current.mode !== next.mode || current.revision !== next.revision;
  return !changed || !guard || guard();
}
