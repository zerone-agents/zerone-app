export function resolveSessionDirectory(
  workingDirectory: string,
  workspaceDirectory?: string,
): string {
  return workingDirectory || workspaceDirectory || '';
}

export interface DirectoryRequestToken {
  directory: string;
  generation: number;
}

export interface DirectoryRequestGuard {
  update(directory: string): void;
  capture(): DirectoryRequestToken;
  accepts(request: DirectoryRequestToken): boolean;
}

function createRequestGuard(
  initialDirectory: string,
  advanceOnCapture: boolean,
): DirectoryRequestGuard {
  let currentDirectory = initialDirectory;
  let generation = 0;

  return {
    update(directory) {
      if (directory === currentDirectory) return;
      currentDirectory = directory;
      generation += 1;
    },
    capture() {
      if (advanceOnCapture) generation += 1;
      return { directory: currentDirectory, generation };
    },
    accepts(request) {
      return request.directory !== ''
        && request.directory === currentDirectory
        && request.generation === generation;
    },
  };
}

export function createDirectoryRequestGuard(initialDirectory: string): DirectoryRequestGuard {
  return createRequestGuard(initialDirectory, false);
}

export function createLatestDirectoryRequestGuard(initialDirectory: string): DirectoryRequestGuard {
  return createRequestGuard(initialDirectory, true);
}
