import { installTestDataDir } from './test-data-dir';

const cleanupTestDataDir = installTestDataDir();

process.on('exit', cleanupTestDataDir);
