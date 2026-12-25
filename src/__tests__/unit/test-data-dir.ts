import fs from 'fs';
import os from 'os';
import path from 'path';

export function installTestDataDir(env: NodeJS.ProcessEnv = process.env): () => void {
  const ownerPid = String(process.pid);
  const inheritedOwnerPid = env.ZERONE_TEST_DATA_DIR_OWNER_PID;

  if (env.ZERONE_DATA_DIR && (!inheritedOwnerPid || inheritedOwnerPid === ownerPid)) {
    return () => {};
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-unit-'));
  const originalHome = env.HOME;
  const originalProfile = env.USERPROFILE;
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-unit-home-'));
  env.ZERONE_DATA_DIR = dataDir;
  env.ZERONE_TEST_DATA_DIR_OWNER_PID = ownerPid;
  env.HOME = homeDir;
  env.USERPROFILE = homeDir;

  return () => {
    if (env.ZERONE_DATA_DIR === dataDir) {
      delete env.ZERONE_DATA_DIR;
    }
    if (env.ZERONE_TEST_DATA_DIR_OWNER_PID === ownerPid) {
      delete env.ZERONE_TEST_DATA_DIR_OWNER_PID;
    }
    if (env.HOME === homeDir) {
      if (originalHome === undefined) delete env.HOME;
      else env.HOME = originalHome;
    }
    if (env.USERPROFILE === homeDir) {
      if (originalProfile === undefined) delete env.USERPROFILE;
      else env.USERPROFILE = originalProfile;
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(homeDir, { recursive: true, force: true });
    } catch {
      // Cleanup must not mask the test process result.
    }
  };
}
