// Loaded at the debugger's first-statement pause for local acceptance only.
/* eslint-disable @typescript-eslint/no-require-imports -- The paused CommonJS main needs a synchronous bootstrap. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, globalShortcut, powerSaveBlocker, utilityProcess } = require('electron');

const fixtureRoot = process.env.ZERONE_ACCEPTANCE_PROFILE;
assert.ok(fixtureRoot && path.isAbsolute(fixtureRoot));
const realRoot = fs.realpathSync(fixtureRoot);
const temporaryRoot = fs.realpathSync(os.tmpdir());
assert.ok(realRoot.startsWith(`${temporaryRoot}${path.sep}zerone-native-acceptance-`));
assert.equal(fs.readFileSync(path.join(realRoot, 'acceptance-profile'), 'utf8'), 'isolated-native-acceptance');

// Inject the filesystem location dependency before the packaged main module loads.
// In particular, this covers its own os.homedir() calls and the child server environment.
os.homedir = () => realRoot;
require('node:module').syncBuiltinESMExports();
for (const key of ['home', 'appData', 'userData', 'sessionData', 'logs']) {
  const directory = path.join(realRoot, key);
  fs.mkdirSync(directory, { recursive: true });
  app.setPath(key, directory);
}
if (process.env.ZERONE_ACCEPTANCE_ACCELERATION === '1') {
  fs.writeFileSync(path.join(app.getPath('userData'), 'hardware-acceleration.json'), JSON.stringify({ enabled: true }));
}
process.env.ZERONE_DATA_DIR = path.join(realRoot, '.zerone');
fs.mkdirSync(process.env.ZERONE_DATA_DIR, { recursive: true });
// Seed completed maintenance so this fresh profile does not invoke unrelated Dreaming agents.
fs.writeFileSync(path.join(process.env.ZERONE_DATA_DIR, 'dream-last-run.json'), JSON.stringify({ timestamp: Date.now() }));
// Avoid loading the user's interactive shell profile or registering OS-wide integrations.
process.env.SHELL = '/usr/bin/false';
app.setAsDefaultProtocolClient = () => false;
app.setLoginItemSettings = () => { throw new Error('OS login-item mutation is outside native acceptance'); };
globalShortcut.register = () => false;
const power = { ids: new Set(), history: [] };
const start = powerSaveBlocker.start.bind(powerSaveBlocker);
const stop = powerSaveBlocker.stop.bind(powerSaveBlocker);
powerSaveBlocker.start = type => {
  const id = start(type);
  power.ids.add(id); power.history.push({ action: 'start', type, id });
  return id;
};
powerSaveBlocker.stop = id => {
  stop(id); power.ids.delete(id); power.history.push({ action: 'stop', id });
};
globalThis.__nativeAcceptancePower = power;
if (process.env.ZERONE_ACCEPTANCE_CHAT === '1') {
  const fork = utilityProcess.fork.bind(utilityProcess);
  utilityProcess.fork = (modulePath, args, options) => {
    if (options?.serviceName !== 'zerone-server') return fork(modulePath, args, options);
    const child = fork(path.join(__dirname, 'electron-server-entry.cjs'), [modulePath, ...args], options);
    globalThis.__nativeAcceptanceServer = child;
    globalThis.__nativeAcceptanceStreams = [];
    child.on('message', message => {
      if (message.type === 'acceptance-stream-ready') globalThis.__nativeAcceptanceStreams.push(message.sessionId);
    });
    return child;
  };
}
console.log(`[native-acceptance] isolated profile: ${realRoot}`);
