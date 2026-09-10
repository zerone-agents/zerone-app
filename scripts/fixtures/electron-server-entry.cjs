/* eslint-disable @typescript-eslint/no-require-imports -- Synchronous fixture before the real standalone entry. */
require('./electron-stream-source.cjs');
require(process.argv[2]);
