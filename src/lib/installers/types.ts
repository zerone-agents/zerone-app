export interface DependencyStatus {
  name: string;
  installed: boolean;
  version: string | null;
}

export interface InstallResult {
  success: boolean;
  error?: string;
  version?: string;
}

export interface DependencyInstaller {
  name: string;
  displayName: string;
  checkInstalled(): Promise<DependencyStatus>;
  install(onProgress?: (message: string) => void, locale?: string): Promise<InstallResult>;
}