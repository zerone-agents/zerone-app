/** Select content without substituting a file path for a pending secure text load. */
export function previewCopyContent(options: {
  isDiff: boolean;
  diff?: string;
  editMode: boolean;
  editContent: string;
  secureMode: boolean;
  secureText?: string;
  legacyText?: string;
  filePath: string;
}): string | undefined {
  if (options.isDiff) return options.diff;
  if (options.editMode) return options.editContent;
  if (options.secureMode) return options.secureText;
  return options.legacyText ?? options.filePath;
}
