export interface StorageStartupHost {
  packaged: boolean;
  ownsSingleInstanceLock: boolean;
  serverRunning: boolean;
  customUserDataProfile: boolean;
}
/** Only the packaged, default-profile host can initiate the automatic upgrade. */
export function assertExclusiveDesktopStorageStartup(host: StorageStartupHost): void {
  if(!host.packaged || !host.ownsSingleInstanceLock || host.serverRunning || host.customUserDataProfile) {
    throw new Error('Session storage upgrade requires exclusive packaged desktop startup');
  }
}
