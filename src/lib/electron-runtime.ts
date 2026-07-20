interface RuntimeVersions {
  readonly [key: string]: string | undefined;
  electron?: string;
}

interface RuntimeEnvironment {
  readonly [key: string]: string | undefined;
  ELECTRON_RUN_AS_NODE?: string;
}

export function isElectronAppRuntime(
  versions: RuntimeVersions,
  environment: RuntimeEnvironment
): boolean {
  return Boolean(versions.electron) && environment.ELECTRON_RUN_AS_NODE !== '1';
}
