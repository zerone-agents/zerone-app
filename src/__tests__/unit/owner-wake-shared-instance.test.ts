import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import * as ts from 'typescript';

interface WakeModule {
  registerOwnerCronWakeHandler(handler: (() => void | Promise<void>) | null): void;
  unregisterOwnerCronWakeHandler(handler: () => void | Promise<void>): void;
  wakeOwnerCronTasks(): void;
}

const WAKE_GLOBAL_KEY = '__zerone_owner_cron_wake_handler__';

function ownerWakeJavaScript(): string {
  const source = fs.readFileSync(path.join(process.cwd(), 'src/lib/cron/owner-wake.ts'), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

/** Each call creates a fresh module scope, like duplicate Next bundle chunks. */
function instantiateOwnerWake(javascript: string): WakeModule {
  const hostModule = { exports: {} as Record<string, unknown> };
  const factory = vm.runInThisContext(
    `(function (exports, module, require) { ${javascript}\n})`,
    { filename: 'owner-wake-vm-instance.js' },
  ) as (exports: unknown, module: unknown, require: (id: string) => unknown) => void;
  factory(hostModule.exports, hostModule, (id: string) => { throw new Error(`Unexpected require: ${id}`); });
  return hostModule.exports as unknown as WakeModule;
}

function clearSharedHandler(): void {
  delete (globalThis as Record<string, unknown>)[WAKE_GLOBAL_KEY];
}

test.afterEach(clearSharedHandler);

test('two independent owner-wake module instances share register/wake through the fixed globalThis key', () => {
  const javascript = ownerWakeJavaScript();
  const registrationChunk = instantiateOwnerWake(javascript);
  const chatRouteChunk = instantiateOwnerWake(javascript);
  assert.notEqual(registrationChunk, chatRouteChunk);

  const calls: string[] = [];
  registrationChunk.registerOwnerCronWakeHandler(() => { calls.push('registered'); });
  chatRouteChunk.wakeOwnerCronTasks();
  assert.deepEqual(calls, ['registered']);

  chatRouteChunk.registerOwnerCronWakeHandler(() => { calls.push('replaced'); });
  registrationChunk.wakeOwnerCronTasks();
  assert.deepEqual(calls, ['registered', 'replaced']);
  assert.equal(typeof (globalThis as Record<string, unknown>)[WAKE_GLOBAL_KEY], 'function');
});

test('match-only unregister keeps a replacement handler from another module instance', () => {
  const javascript = ownerWakeJavaScript();
  const first = instantiateOwnerWake(javascript);
  const second = instantiateOwnerWake(javascript);
  let firstCalls = 0;
  let secondCalls = 0;
  const firstHandler = () => { firstCalls++; };
  const secondHandler = () => { secondCalls++; };

  first.registerOwnerCronWakeHandler(firstHandler);
  second.registerOwnerCronWakeHandler(secondHandler);
  // The first chunk is stopping, but the shared slot now belongs to the second.
  first.unregisterOwnerCronWakeHandler(firstHandler);
  first.wakeOwnerCronTasks();
  assert.equal(firstCalls, 0);
  assert.equal(secondCalls, 1);

  second.unregisterOwnerCronWakeHandler(secondHandler);
  first.wakeOwnerCronTasks();
  assert.equal(secondCalls, 1);
  assert.equal((globalThis as Record<string, unknown>)[WAKE_GLOBAL_KEY], undefined);
});
