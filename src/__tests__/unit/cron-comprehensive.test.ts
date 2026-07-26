/**
 * Cron 定时任务系统 — 综合单元测试
 *
 * 覆盖范围：
 * 1. cron-parser: Cron 表达式解析 + nextRun 计算
 * 2. cron-human: Cron 表达式可读化
 * 3. CronScheduler: 调度引擎逻辑（mock storage）
 * 4. SqliteCronStorage: 存储层 CRUD
 * 5. CronExecution DB: 执行记录数据库操作
 *
 * 运行方式:
 *   npx tsx --test src/__tests__/unit/cron-comprehensive.test.ts
 *
 * 注意:
 *   - 涉及 SQLite 的测试需要 better-sqlite3 编译版本与当前 Node.js 版本匹配
 *   - 如果遇到 NODE_MODULE_VERSION 错误，需先执行 npm rebuild
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

// ════════════════════════════════════════════════════════════════
// 1. cron-parser: 纯函数，无外部依赖
// ════════════════════════════════════════════════════════════════

import {
  parseCronExpression,
  computeNextCronRun,
  nextCronRunMs,
} from '../../lib/cron-parser';

describe('cron-parser: parseCronExpression', () => {
  it('parses wildcard expression * * * * *', () => {
    const result = parseCronExpression('* * * * *');
    assert.ok(result);
    assert.equal(result!.minute.length, 60);
    assert.equal(result!.hour.length, 24);
    assert.equal(result!.dayOfMonth.length, 31);
    assert.equal(result!.month.length, 12);
    assert.equal(result!.dayOfWeek.length, 7);
  });

  it('parses step expression */5 * * * *', () => {
    const result = parseCronExpression('*/5 * * * *');
    assert.ok(result);
    assert.deepEqual(result!.minute, [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  });

  it('parses range with step 0-30/5 * * * *', () => {
    const result = parseCronExpression('0-30/5 * * * *');
    assert.ok(result);
    assert.deepEqual(result!.minute, [0, 5, 10, 15, 20, 25, 30]);
  });

  it('parses comma-separated values 0,15,30,45 * * * *', () => {
    const result = parseCronExpression('0,15,30,45 * * * *');
    assert.ok(result);
    assert.deepEqual(result!.minute, [0, 15, 30, 45]);
  });

  it('parses weekday range 0 9 * * 1-5', () => {
    const result = parseCronExpression('0 9 * * 1-5');
    assert.ok(result);
    assert.deepEqual(result!.dayOfWeek, [1, 2, 3, 4, 5]);
  });

  it('treats day-of-week 7 as Sunday (0)', () => {
    const result = parseCronExpression('0 9 * * 7');
    assert.ok(result);
    assert.deepEqual(result!.dayOfWeek, [0]);
  });

  it('rejects wrong field count', () => {
    assert.equal(parseCronExpression('* * *'), null);
    assert.equal(parseCronExpression('* * * * * *'), null);
    assert.equal(parseCronExpression(''), null);
  });

  it('rejects out-of-range values', () => {
    assert.equal(parseCronExpression('60 * * * *'), null);
    assert.equal(parseCronExpression('* 24 * * *'), null);
  });

  it('rejects zero step', () => {
    assert.equal(parseCronExpression('*/0 * * * *'), null);
  });

  it('rejects reversed range', () => {
    assert.equal(parseCronExpression('30-10 * * * *'), null);
  });

  it('rejects unparseable field', () => {
    assert.equal(parseCronExpression('abc * * * *'), null);
  });
});

describe('cron-parser: computeNextCronRun', () => {
  it('finds next minute for * * * * *', () => {
    const fields = parseCronExpression('* * * * *')!;
    const from = new Date(2026, 0, 1, 12, 0, 0);
    const next = computeNextCronRun(fields, from);
    assert.ok(next);
    assert.equal(next!.getMinutes(), 1);
  });

  it('finds next hour for 0 * * * *', () => {
    const fields = parseCronExpression('0 * * * *')!;
    const from = new Date(2026, 0, 1, 12, 30, 0);
    const next = computeNextCronRun(fields, from);
    assert.ok(next);
    assert.equal(next!.getMinutes(), 0);
    assert.equal(next!.getHours(), 13);
  });

  it('finds same day when before target time', () => {
    const fields = parseCronExpression('0 9 * * *')!;
    const from = new Date(2026, 0, 1, 8, 0, 0);
    const next = computeNextCronRun(fields, from);
    assert.ok(next);
    assert.equal(next!.getHours(), 9);
  });

  it('rolls to next day when after target time', () => {
    const fields = parseCronExpression('0 9 * * *')!;
    const from = new Date(2026, 0, 1, 10, 0, 0);
    const next = computeNextCronRun(fields, from);
    assert.ok(next);
    assert.equal(next!.getDate(), 2);
    assert.equal(next!.getHours(), 9);
  });

  it('handles month boundary for 0 0 1 * *', () => {
    const fields = parseCronExpression('0 0 1 * *')!;
    const from = new Date(2026, 0, 15, 0, 0, 0);
    const next = computeNextCronRun(fields, from);
    assert.ok(next);
    assert.equal(next!.getMonth(), 1);
    assert.equal(next!.getDate(), 1);
  });
});

describe('cron-parser: nextCronRunMs', () => {
  it('returns ms timestamp', () => {
    const from = new Date(2026, 0, 1, 12, 0, 0).getTime();
    const result = nextCronRunMs('* * * * *', from);
    assert.equal(typeof result, 'number');
    assert.ok(result! > from);
  });

  it('returns null for invalid expression', () => {
    assert.equal(nextCronRunMs('invalid', Date.now()), null);
  });
});

// ════════════════════════════════════════════════════════════════
// 2. cron-human: 纯函数，无外部依赖
// ════════════════════════════════════════════════════════════════

import { cronToHuman } from '../../lib/cron-human';

describe('cron-human: cronToHuman', () => {
  it('*/1 -> Every minute', () => assert.equal(cronToHuman('*/1 * * * *'), 'Every minute'));
  it('*/5 -> Every 5 minutes', () => assert.equal(cronToHuman('*/5 * * * *'), 'Every 5 minutes'));
  it('0 * -> Every hour', () => assert.equal(cronToHuman('0 * * * *'), 'Every hour'));
  it('30 * -> Every hour at :30', () => assert.equal(cronToHuman('30 * * * *'), 'Every hour at :30'));
  it('0 */2 -> Every 2 hours', () => assert.equal(cronToHuman('0 */2 * * *'), 'Every 2 hours'));

  it('0 9 * * * -> Every day at 09:00', () => {
    const r = cronToHuman('0 9 * * *');
    assert.ok(r.includes('09:00'));
    assert.ok(r.startsWith('Every day'));
  });

  it('0 9 * * 1 -> Every Mon', () => assert.ok(cronToHuman('0 9 * * 1').includes('Mon')));
  it('0 9 * * 1-5 -> Weekdays', () => assert.ok(cronToHuman('0 9 * * 1-5').startsWith('Weekdays')));
  it('day 7 -> Sun', () => assert.ok(cronToHuman('0 9 * * 7').includes('Sun')));

  it('returns original for invalid', () => {
    assert.equal(cronToHuman(''), '');
    assert.equal(cronToHuman('42'), '42');
    assert.equal(cronToHuman('* * *'), '* * *');
  });

  it('returns original for unsupported', () => assert.equal(cronToHuman('0 9 15 * *'), '0 9 15 * *'));
  it('trims whitespace', () => assert.equal(cronToHuman('  */5 * * * *  '), 'Every 5 minutes'));
});

// ════════════════════════════════════════════════════════════════
// 3. CronScheduler: mock storage (use require for SDK compat)
// ════════════════════════════════════════════════════════════════

/* eslint-disable @typescript-eslint/no-require-imports */
const { CronScheduler } = require('../../lib/cron/cron-scheduler') as typeof import('../../lib/cron/cron-scheduler');
import type { CronStorage, CronTask } from '@zerone-agent/open-agent-sdk';

type CronTaskLike = CronTask;

class MockStorage implements CronStorage {
  tasks: CronTaskLike[] = [];
  removeCalls: string[][] = [];
  markFiredCalls: Array<{ ids: string[]; firedAt: number }> = [];

  constructor(initial: CronTaskLike[] = []) { this.tasks = initial; }

  async load() { return this.tasks.map((t) => ({ ...t })); }
  async save(ts: CronTaskLike[]) { this.tasks = ts.map((t) => ({ ...t })); }
  async add(t: Omit<CronTaskLike, 'id' | 'createdAt'>) {
    const id = `task-${this.tasks.length + 1}`;
    this.tasks.push({ ...t, id, createdAt: Date.now() });
    return id;
  }
  async remove(ids: string[]) {
    this.removeCalls.push([...ids]);
    this.tasks = this.tasks.filter((t) => !ids.includes(t.id));
  }
  async markFired(ids: string[], firedAt: number) {
    this.markFiredCalls.push({ ids: [...ids], firedAt });
    this.tasks = this.tasks.map((t) =>
      ids.includes(t.id) ? { ...t, lastFiredAt: firedAt } : t
    );
  }
}

type SI = { check(): Promise<void>; stopped: boolean };

async function checkNow(scheduler: InstanceType<typeof CronScheduler>, now: number) {
  const s = scheduler as unknown as SI;
  s.stopped = false;
  const orig = Date.now;
  Date.now = () => now;
  try { await s.check(); } finally { Date.now = orig; }
}

function mkTask(o: Partial<CronTaskLike> = {}): CronTaskLike {
  return { id: '00000000-task', cron: '* * * * *', prompt: 'p', createdAt: 0, recurring: true, permanent: false, ...o };
}

describe('CronScheduler', () => {
  it('fires due recurring task and reschedules', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const st = new MockStorage([mkTask({ id: '00000000-due', createdAt: now - 120_000 })]);
    const fired: string[] = [];
    const sched = new CronScheduler({ storage: st, onDue: async (t: CronTaskLike) => { fired.push(t.id); } });
    await checkNow(sched, now);
    assert.deepEqual(fired, ['00000000-due']);
    assert.equal(st.markFiredCalls.length, 1);
    assert.equal(st.removeCalls.length, 0);
  });

  it('skips future tasks', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const st = new MockStorage([mkTask({ id: '00000000-fut', createdAt: now, cron: '0 0 * * *' })]);
    const fired: string[] = [];
    const sched = new CronScheduler({ storage: st, onDue: async (t: CronTaskLike) => { fired.push(t.id); } });
    await checkNow(sched, now);
    assert.deepEqual(fired, []);
  });

  it('removes one-shot task after firing', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const past = now - 120_000;
    const st = new MockStorage([mkTask({ id: '00000000-os', createdAt: past, recurring: false, cron: '* * * * *' })]);
    const fired: string[] = [];
    const sched = new CronScheduler({ storage: st, onDue: async (t: CronTaskLike) => { fired.push(t.id); } });
    await checkNow(sched, now);
    assert.deepEqual(fired, ['00000000-os']);
    assert.equal(st.removeCalls.length, 1);
  });

  it('removes aged non-permanent recurring task', async () => {
    const now = Date.UTC(2026, 0, 8, 12, 0, 0);
    const past = now - 7 * 24 * 60 * 60 * 1000 - 1;
    const st = new MockStorage([mkTask({ id: '00000000-aged', createdAt: past, recurring: true, permanent: false })]);
    const fired: string[] = [];
    const sched = new CronScheduler({ storage: st, onDue: async (t: CronTaskLike) => { fired.push(t.id); } });
    await checkNow(sched, now);
    assert.deepEqual(fired, ['00000000-aged']);
    assert.equal(st.removeCalls.length, 1);
  });

  it('keeps permanent recurring task even when aged', async () => {
    const now = Date.UTC(2026, 0, 8, 12, 0, 0);
    const past = now - 7 * 24 * 60 * 60 * 1000 - 1;
    const st = new MockStorage([mkTask({ id: '00000000-perm', createdAt: past, recurring: true, permanent: true })]);
    const fired: string[] = [];
    const sched = new CronScheduler({ storage: st, onDue: async (t: CronTaskLike) => { fired.push(t.id); } });
    await checkNow(sched, now);
    assert.deepEqual(fired, ['00000000-perm']);
    assert.equal(st.markFiredCalls.length, 1);
    assert.equal(st.removeCalls.length, 0);
  });

  it('does not re-fire in-flight task', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const st = new MockStorage([mkTask({ id: '00000000-due', createdAt: now - 120_000 })]);
    const fired: string[] = [];
    const sched = new CronScheduler({
      storage: st,
      onDue: async () => {
        fired.push('x');
        await checkNow(sched, now);
      },
    });
    await checkNow(sched, now);
    assert.equal(fired.length, 1);
  });

  it('handles submission error gracefully', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const st = new MockStorage([mkTask({ id: '00000000-err', createdAt: now - 120_000 })]);
    const sched = new CronScheduler({ storage: st, onDue: async () => { throw new Error('boom'); } });
    await checkNow(sched, now);
  });

  it('cleans up deleted tasks from internal state', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const st = new MockStorage([mkTask({ id: '00000000-due', createdAt: now - 120_000 })]);
    const sched = new CronScheduler({ storage: st, onDue: async () => {} });
    await checkNow(sched, now);
    st.tasks = [];
    await checkNow(sched, now); // should not throw
  });

  it('does not start due work while the system is sleeping', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const st = new MockStorage([mkTask({ id: '00000000-sleeping', createdAt: now - 120_000 })]);
    const fired: string[] = [];
    const sched = new CronScheduler({ storage: st, onDue: async (task: CronTaskLike) => { fired.push(task.id); } });

    await sched.suspendForSystemSleep();
    await checkNow(sched, now);

    assert.deepEqual(fired, []);
  });

  it('runs the most recent trigger missed during system sleep after resume', async () => {
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const st = new MockStorage([mkTask({ id: '00000000-missed', createdAt: now - 120_000 })]);
    const fired: string[] = [];
    const sched = new CronScheduler({ storage: st, onDue: async (task: CronTaskLike) => { fired.push(task.id); } });
    const internal = sched as unknown as { stopped: boolean; nextFireAt: Map<string, number> };
    internal.stopped = false;
    internal.nextFireAt.set('00000000-missed', now - 1);

    const originalNow = Date.now;
    Date.now = () => now;
    try {
      await sched.suspendForSystemSleep();
      await sched.resumeFromSystemSleep();
    } finally {
      Date.now = originalNow;
    }

    assert.deepEqual(fired, ['00000000-missed']);
    assert.deepEqual(st.markFiredCalls, [{ ids: ['00000000-missed'], firedAt: now }]);
  });
});

// ════════════════════════════════════════════════════════════════
// 4. SqliteCronStorage + 5. CronExecution DB
// ════════════════════════════════════════════════════════════════

describe('SqliteCronStorage CRUD', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    try { (require('../../lib/db') as typeof import('../../lib/db')).closeDb(); } catch {}
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} tmpDir = undefined; }
  });

  it('adds and loads a task', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { SqliteCronStorage } = require('../../lib/cron/cron-storage');
    const s = new SqliteCronStorage();
    await s.add({ cron: '*/5 * * * *', prompt: 'test', recurring: true, permanent: false });
    const tasks = await s.load();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].cron, '*/5 * * * *');
  });

  it('saves and loads preserving order', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { SqliteCronStorage } = require('../../lib/cron/cron-storage');
    const s = new SqliteCronStorage();
    await s.save([
      { id: 'b', cron: '0 10 * * *', prompt: 'newer', createdAt: 300, lastFiredAt: undefined, recurring: true, permanent: false },
      { id: 'a', cron: '0 9 * * *', prompt: 'older', createdAt: 100, lastFiredAt: 150, recurring: false, permanent: true },
    ]);
    const tasks = await s.load();
    assert.deepEqual(tasks.map((t: { id: string }) => t.id), ['a', 'b']);
  });

  it('removes task by id', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { SqliteCronStorage } = require('../../lib/cron/cron-storage');
    const s = new SqliteCronStorage();
    const id1 = await s.add({ cron: '* * * * *', prompt: '1', recurring: true });
    const id2 = await s.add({ cron: '* * * * *', prompt: '2', recurring: true });
    await s.remove([id1]);
    const tasks = await s.load();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, id2);
  });

  it('marks task fired', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { SqliteCronStorage } = require('../../lib/cron/cron-storage');
    const s = new SqliteCronStorage();
    const id = await s.add({ cron: '* * * * *', prompt: 'p', recurring: true });
    await s.markFired([id], 999);
    const tasks = await s.load();
    assert.equal(tasks[0].lastFiredAt, 999);
  });

  it('loads server-owned next run and validation fields', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { SqliteCronStorage } = require('../../lib/cron/cron-storage');
    const { getDb } = require('../../lib/db') as typeof import('../../lib/db');
    const s = new SqliteCronStorage();
    const id = await s.add({ cron: '* * * * *', prompt: 'p', recurring: true });
    getDb().prepare(
      'UPDATE cron_tasks SET next_run_at = ?, validation_error = ? WHERE id = ?'
    ).run(1_789_876_543_210, 'Invalid cron expression', id);

    const tasks = await s.load();

    assert.equal(tasks[0].nextRunAt, 1_789_876_543_210);
    assert.equal(tasks[0].validationError, 'Invalid cron expression');
  });

  it('persists agent_id', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { SqliteCronStorage } = require('../../lib/cron/cron-storage');
    const s = new SqliteCronStorage();
    await s.add({ cron: '0 9 * * *', prompt: 'p', recurring: true, agentId: 'finance' });
    const tasks = await s.load();
    assert.equal(tasks[0].agentId, 'finance');
  });

  it('save() replaces all atomically', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { SqliteCronStorage } = require('../../lib/cron/cron-storage');
    const s = new SqliteCronStorage();
    await s.add({ cron: '* * * * *', prompt: 'old', recurring: true });
    await s.save([{ id: 'n1', cron: '0 0 * * *', prompt: 'new', createdAt: Date.now(), lastFiredAt: undefined, recurring: false, permanent: true }]);
    const tasks = await s.load();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].prompt, 'new');
  });
});

describe('CronExecution DB operations', () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    try { (require('../../lib/db') as typeof import('../../lib/db')).closeDb(); } catch {}
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} tmpDir = undefined; }
  });

  it('creates and retrieves execution', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { createCronExecution, getCronExecution } = require('../../lib/db');
    const id = createCronExecution('t1', null, 'prompt');
    const e = getCronExecution(id);
    assert.ok(e);
    assert.equal(e.cron_task_id, 't1');
    assert.equal(e.status, 'running');
  });

  it('updates status and output', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { createCronExecution, updateCronExecution, getCronExecution } = require('../../lib/db');
    const id = createCronExecution('t1', null, 'p');
    updateCronExecution(id, { status: 'succeeded', output: 'done' });
    const e = getCronExecution(id);
    assert.equal(e.status, 'succeeded');
    assert.equal(e.output, 'done');
  });

  it('updates session_id', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { createCronExecution, updateCronExecution, getCronExecution } = require('../../lib/db');
    const id = createCronExecution('t1', null, 'p');
    updateCronExecution(id, { session_id: 'sess-1', status: 'running' });
    assert.equal(getCronExecution(id).session_id, 'sess-1');
  });

  it('deletes execution', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { createCronExecution, deleteCronExecution, getCronExecution } = require('../../lib/db');
    const id = createCronExecution('t1', null, 'p');
    deleteCronExecution(id);
    assert.equal(getCronExecution(id), undefined);
  });

  it('lists executions per task', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { createCronExecution, getCronExecutions } = require('../../lib/db');
    createCronExecution('a', null, 'p1');
    createCronExecution('a', null, 'p2');
    createCronExecution('b', null, 'p3');
    assert.equal(getCronExecutions('a', 10, 0).length, 2);
    assert.equal(getCronExecutions('b', 10, 0).length, 1);
  });

  it('filters unread terminal executions and exposes all execution dates', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const {
      createCronExecution,
      updateCronExecution,
      markCronExecutionRead,
      getCronExecutions,
      getCronExecutionsCount,
      getCronExecutionDates,
      getDb,
    } = require('../../lib/db');
    const unreadId = createCronExecution('t1', null, 'unread');
    const readId = createCronExecution('t1', null, 'read');
    updateCronExecution(unreadId, { status: 'succeeded' });
    updateCronExecution(readId, { status: 'failed' });
    markCronExecutionRead(readId);
    getDb().prepare('UPDATE cron_executions SET started_at = ? WHERE id = ?').run('2026-07-20 10:00:00', unreadId);
    getDb().prepare('UPDATE cron_executions SET started_at = ? WHERE id = ?').run('2026-07-21 10:00:00', readId);

    assert.deepEqual(getCronExecutions('t1', 10, 0, true).map((execution: { id: string }) => execution.id), [unreadId]);
    assert.equal(getCronExecutionsCount('t1', true), 1);
    assert.deepEqual(getCronExecutionDates('t1'), ['2026/07/21', '2026/07/20']);
    assert.deepEqual(getCronExecutions('t1', 10, 0, false, '2026-07-20').map((execution: { id: string }) => execution.id), [unreadId]);
  });

  it('deduplicates by scheduled_fire_time', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    const { createExecutionIfNotExists, getCronExecutions } = require('../../lib/db');
    const ft = Date.UTC(2026, 0, 1, 12, 0, 0);
    const id1 = createExecutionIfNotExists('t1', 'p', ft);
    const id2 = createExecutionIfNotExists('t1', 'p', ft);
    assert.ok(id1);
    assert.equal(id2, null);
    assert.equal(getCronExecutions('t1', 10, 0).length, 1);
  });
});
