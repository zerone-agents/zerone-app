/* eslint-disable @typescript-eslint/no-require-imports -- Electron utility-process preload is synchronous CommonJS. */
// Replace only the SDK's stream source. The packaged route, collector, registry, DB and sockets stay real.
const assert = require('node:assert/strict');
assert.equal(process.env.ZERONE_ACCEPTANCE_CHAT, '1');
const controllers = new Map();
let registry;
Object.defineProperty(globalThis, '__streamRegistry__', {
  configurable: true,
  get: () => registry,
  set(value) {
    registry = value;
    const register = value.register.bind(value);
    value.register = (sessionId, _createStream, options) => register(sessionId, abort => new ReadableStream({
      start(controller) {
        controllers.set(sessionId, controller);
        process.parentPort.postMessage({ type: 'acceptance-stream-ready', sessionId });
        abort.signal.addEventListener('abort', () => {
          if (controllers.get(sessionId) !== controller) return;
          controllers.delete(sessionId); controller.close();
        }, { once: true });
      },
      cancel() { controllers.delete(sessionId); },
    }), options);
  },
});
console.log('[native-acceptance] controlled SDK source installed');
process.parentPort.on('message', ({ data }) => {
  if (data.type === 'acceptance-inspect') {
    process.parentPort.postMessage({ type: 'acceptance-state', requestId: data.requestId,
      state: { sourceControllers: controllers.size,
        retainedGenerations: registry ? [...registry.generations.values()].reduce((sum, values) => sum + values.size, 0) : 0,
        memory: process.memoryUsage() } });
    return;
  }
  if (data.type !== 'acceptance-stream') return;
  const controller = controllers.get(data.sessionId);
  if (!controller) throw new Error('Missing fixture stream ' + data.sessionId);
  if (data.fixtureOutputBytes !== undefined) {
    assert.equal(data.event.type, 'tool_output');
    assert.ok(Number.isInteger(data.fixtureOutputBytes) && data.fixtureOutputBytes > 0 && data.fixtureOutputBytes <= 10 * 1024 * 1024);
    data.event.data = 'x'.repeat(data.fixtureOutputBytes);
  }
  controller.enqueue(data.event);
  if (data.event.type === 'done') { controllers.delete(data.sessionId); controller.close(); }
});
