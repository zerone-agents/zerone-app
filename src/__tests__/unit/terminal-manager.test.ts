import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalManager } from '../../../electron/terminal-manager';
import type { PtyProcess } from '../../../electron/pty-loader';

interface FakePty {
  process: PtyProcess;
  emitData: (data: string) => void;
  emitExit: (exitCode: number) => boolean;
  dataDisposals: number;
  exitDisposals: number;
  kills: number;
  writes: string[];
  resizes: Array<[number, number]>;
}

function createFakePty(pid: number): FakePty {
  let dataHandler: ((data: string) => void) | null = null;
  let exitHandler: ((event: { exitCode: number; signal?: number }) => void) | null = null;
  const state = {
    dataDisposals: 0,
    exitDisposals: 0,
    kills: 0,
    writes: [] as string[],
    resizes: [] as Array<[number, number]>,
  };
  const process: PtyProcess = {
    pid,
    onData: (callback) => {
      dataHandler = callback;
      return { dispose: () => { state.dataDisposals++; dataHandler = null; } };
    },
    onExit: (callback) => {
      exitHandler = callback;
      return { dispose: () => { state.exitDisposals++; } };
    },
    write: (data) => { state.writes.push(data); },
    resize: (cols, rows) => { state.resizes.push([cols, rows]); },
    kill: () => { state.kills++; },
  };
  return {
    process,
    emitData: (data) => dataHandler?.(data),
    emitExit: (exitCode) => {
      if (!exitHandler) return false;
      exitHandler({ exitCode });
      return true;
    },
    get dataDisposals() { return state.dataDisposals; },
    get exitDisposals() { return state.exitDisposals; },
    get kills() { return state.kills; },
    get writes() { return state.writes; },
    get resizes() { return state.resizes; },
  };
}

test('only dev terminals drop inherited NO_COLOR and explicit overrides still win', () => {
  const previous = process.env.NO_COLOR;
  process.env.NO_COLOR = '1';
  try {
    const seen: Array<string | undefined> = [];
    for (const dev of [true, false]) {
      const manager = new TerminalManager(() => (_shell, _args, options) => {
        seen.push(options.env.NO_COLOR);
        return createFakePty(42).process;
      }, dev);
      const opts = { cwd: process.cwd(), cols: 80, rows: 24, shellEnv: { NO_COLOR: '1' } };
      manager.create('default', opts);
      manager.create('explicit', { ...opts, env: { NO_COLOR: 'yes' } });
      manager.killAll();
    }
    assert.deepEqual(seen, [undefined, 'yes', '1', 'yes']);
    assert.equal(process.env.NO_COLOR, '1');
  } finally {
    if (previous === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = previous;
  }
});

test('TerminalManager writes, resizes, and kills the PTY instance', () => {
  const fake = createFakePty(42);
  const manager = new TerminalManager(() => () => fake.process);
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  manager.write('one', 'pwd\n');
  manager.resize('one', 120, 40);
  manager.kill('one');
  assert.deepEqual(fake.writes, ['pwd\n']);
  assert.deepEqual(fake.resizes, [[120, 40]]);
  assert.equal(fake.kills, 1);
});

test('TerminalManager reports unavailable when the factory throws', () => {
  const manager = new TerminalManager(() => { throw new Error('binding missing'); });
  assert.deepEqual(manager.getCapabilities(), { available: false, error: 'binding missing' });
  assert.throws(() => manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 }), /binding missing/);
});

test('TerminalManager routes data and exit events and disposes on natural exit', () => {
  const fake = createFakePty(1);
  const manager = new TerminalManager(() => () => fake.process);
  const data: Array<[string, string]> = [];
  const exits: Array<[string, number]> = [];
  manager.setOnData((id, value) => data.push([id, value]));
  manager.setOnExit((id, code) => exits.push([id, code]));
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  fake.emitData('output');
  fake.emitExit(0);
  assert.deepEqual(data, [['one', 'output']]);
  assert.deepEqual(exits, [['one', 0]]);
  assert.equal(fake.dataDisposals, 1);
  assert.equal(fake.exitDisposals, 1);
  manager.write('one', 'ignored');
  assert.deepEqual(fake.writes, []);
});

test('TerminalManager kill disposes subscriptions and ignores late exit', () => {
  const fake = createFakePty(1);
  const manager = new TerminalManager(() => () => fake.process);
  const exits: number[] = [];
  manager.setOnExit((_, code) => exits.push(code));
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  manager.kill('one');
  assert.equal(fake.emitExit(1), true);
  assert.equal(fake.dataDisposals, 1);
  assert.equal(fake.exitDisposals, 1);
  assert.deepEqual(exits, []);
});

test('TerminalManager replacement ignores a stale exit from the previous process', () => {
  const first = createFakePty(1);
  const second = createFakePty(2);
  const processes = [first, second];
  let index = 0;
  const manager = new TerminalManager(() => () => processes[index++].process);
  const exits: number[] = [];
  manager.setOnExit((_, code) => exits.push(code));
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  assert.equal(first.emitExit(1), true);
  assert.deepEqual(exits, []);
  assert.equal(second.emitExit(0), true);
  assert.deepEqual(exits, [0]);
});

test('TerminalManager killAll kills every terminal from a copied iteration', () => {
  const first = createFakePty(1);
  const second = createFakePty(2);
  const processes = [first, second];
  let index = 0;
  const manager = new TerminalManager(() => () => processes[index++].process);
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  manager.create('two', { cwd: process.cwd(), cols: 80, rows: 24 });
  manager.killAll();
  assert.equal(first.kills, 1);
  assert.equal(second.kills, 1);
});
