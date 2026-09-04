export function resolveSessionDirectory(
  workingDirectory: string,
  workspaceDirectory?: string,
): string {
  return workingDirectory || workspaceDirectory || '';
}

export interface DirectoryRequestGuard {
  update(directory: string): void;
  accepts(directory: string): boolean;
}

export function createDirectoryRequestGuard(initialDirectory: string): DirectoryRequestGuard {
  let currentDirectory = initialDirectory;

  return {
    update(directory) {
      currentDirectory = directory;
    },
    accepts(directory) {
      return directory !== '' && directory === currentDirectory;
    },
  };
}
