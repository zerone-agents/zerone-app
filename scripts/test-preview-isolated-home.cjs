/* eslint-disable @typescript-eslint/no-require-imports -- Node preload for the isolated test server. */
const os = require('node:os');
const path = require('node:path');

const testHome = process.env.ZERONE_PREVIEW_TEST_DIRECTORY;
if (!testHome || !path.isAbsolute(testHome)) throw new Error('Missing isolated test directory');
// The test server is intentionally launched without a HOME or USERPROFILE
// environment variable. Redirect callers of os.homedir() into its fixture.
os.homedir = () => testHome;
require('node:module').syncBuiltinESMExports();
