import type { FilePreviewMode, FileSelection } from './types';

/** Build the canonical file identity used by previews, reducers, and controllers. */
export function createFileSelection(
  currentPath: string | null,
  mode: FilePreviewMode = 'file',
  revision: string | null = null,
): FileSelection {
  return { currentPath, mode, revision };
}
