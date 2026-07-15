import fs from 'fs';
import os from 'os';
import path from 'path';

export function installTestDataDir(env: NodeJS.ProcessEnv = process.env): () => void {
  const ownerPid = String(process.pid);
  const inheritedOwnerPid = env.YIONE_TEST_DATA_DIR_OWNER_PID;

  if (env.YIONE_DATA_DIR && (!inheritedOwnerPid || inheritedOwnerPid === ownerPid)) {
    return () => {};
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-unit-'));
  env.YIONE_DATA_DIR = dataDir;
  env.YIONE_TEST_DATA_DIR_OWNER_PID = ownerPid;

  return () => {
    if (env.YIONE_DATA_DIR === dataDir) {
      delete env.YIONE_DATA_DIR;
    }
    if (env.YIONE_TEST_DATA_DIR_OWNER_PID === ownerPid) {
      delete env.YIONE_TEST_DATA_DIR_OWNER_PID;
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // Cleanup must not mask the test process result.
    }
  };
}
