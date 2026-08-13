import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

const originalFetch = globalThis.fetch;
const originalNodeEnv = process.env.NODE_ENV;
const TRACE_STATE_KEY = '__zerone_llm_request_trace_state__';

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete (globalThis as typeof globalThis & Record<string, unknown>)[TRACE_STATE_KEY];
  Object.defineProperty(process.env, 'NODE_ENV', { value: originalNodeEnv, writable: true, configurable: true, enumerable: true });
});

test('logs only a safe tool schema summary for dev LLM requests', async () => {
  Object.defineProperty(process.env, 'NODE_ENV', { value: 'development', writable: true, configurable: true, enumerable: true });
  const logs: unknown[][] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args);
  globalThis.fetch = async () => new Response(null, { status: 200 });

  try {
    const traceModule = await import(`../../lib/agent-client/llm-request-trace?test=${Date.now()}`);
    traceModule.installDevLlmRequestTrace();
    async function* requestDuringIteration() {
      await fetch('https://example.test/messages', {
        method: 'POST',
        headers: { Authorization: 'Bearer secret' },
        body: JSON.stringify({
          model: 'GLM-5.2',
          system: 'secret prompt',
          messages: [{ role: 'user', content: 'secret message' }],
          tools: [{
            name: 'Read',
            description: 'secret description',
            input_schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
          }],
        }),
      });
      yield 'done';
    }
    for await (const result of traceModule.traceLlmRequestSession('session-1', requestDuringIteration())) {
      // Consume the traced iterator.
      assert.equal(result, 'done');
    }
  } finally {
    console.log = originalLog;
  }

  assert.equal(logs.length, 1);
  assert.match(String(logs[0][0]), /^\[llm-request-tools:session-1\] /);
  const summary = JSON.parse(String(logs[0][0]).replace(/^\[llm-request-tools:session-1\] /, '')) as {
    model: string;
    count: number;
    tools: Array<{ name: string; schema: { type: string; properties: string[]; hash: string } }>;
  };
  assert.deepEqual(summary, {
    model: 'GLM-5.2',
    count: 1,
    tools: [{
      name: 'Read',
      schema: { type: 'object', properties: ['file_path'], hash: summary.tools[0].schema.hash },
    }],
  });
  assert.doesNotMatch(JSON.stringify(logs), /secret|Bearer|description|messages|system/);
});

test('keeps session correlation after a development module reload', async () => {
  Object.defineProperty(process.env, 'NODE_ENV', { value: 'development', writable: true, configurable: true, enumerable: true });
  const logs: unknown[][] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args);
  globalThis.fetch = async () => new Response(null, { status: 200 });

  try {
    const firstModule = await import(`../../lib/agent-client/llm-request-trace?first=${Date.now()}`);
    firstModule.installDevLlmRequestTrace();
    const reloadedModule = await import(`../../lib/agent-client/llm-request-trace?second=${Date.now()}`);
    reloadedModule.installDevLlmRequestTrace();
    async function* requestDuringIteration() {
      await fetch('https://example.test/messages', {
        method: 'POST',
        body: JSON.stringify({ model: 'GLM-5.2', tools: [] }),
      });
      yield 'done';
    }
    for await (const result of reloadedModule.traceLlmRequestSession('reloaded-session', requestDuringIteration())) {
      assert.equal(result, 'done');
    }
  } finally {
    console.log = originalLog;
  }

  assert.equal(logs.length, 1);
  assert.match(String(logs[0][0]), /^\[llm-request-tools:reloaded-session\] /);
});
