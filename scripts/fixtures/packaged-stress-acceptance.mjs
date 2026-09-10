import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function runPackagedStressAcceptance({ page, evaluate, profile, ids, post, deliver, frames, wireStats }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const started = performance.now(), samples = [], rounds = [];
  const cycles = Number(process.argv.find(arg => arg.startsWith('--cycles='))?.split('=')[1] ?? 6);
  assert.ok(Number.isInteger(cycles) && cycles >= 1 && cycles <= 60);
  async function serverState() {
    return evaluate(`new Promise((resolve, reject) => {
      const child = globalThis.__nativeAcceptanceServer, requestId = require('node:crypto').randomUUID();
      const listener = message => {
        if (message.type !== 'acceptance-state' || message.requestId !== requestId) return;
        clearTimeout(timer); child.off('message', listener); resolve(message.state);
      };
      const timer = setTimeout(() => { child.off('message', listener); reject(new Error('Server inspection timeout')); }, 5000);
      child.on('message', listener); child.postMessage({type: 'acceptance-inspect', requestId});
    })`);
  }
  async function sample(label) {
    const beforeGC = await cdp.send('Runtime.getHeapUsage');
    await cdp.send('HeapProfiler.collectGarbage');
    const afterGC = await cdp.send('Runtime.getHeapUsage');
    const value = { label, elapsedMs: performance.now() - started, beforeGC, afterGC,
      dom: await cdp.send('Memory.getDOMCounters'), server: await serverState(),
      processes: await evaluate("require('electron').app.getAppMetrics()"),
      thermalState: await evaluate("require('electron').powerMonitor.getCurrentThermalState?.() ?? 'unavailable'"),
      performance: (await cdp.send('Performance.getMetrics')).metrics };
    samples.push(value);
    await writeFile(path.join(profile, 'stress-samples.json'), JSON.stringify(samples, null, 2));
    console.log('[native-stress]', label, JSON.stringify({ rendererHeapMiB: afterGC.usedSize / 1048576,
      retainedGenerations: value.server.retainedGenerations, sourceControllers: value.server.sourceControllers }));
    return value;
  }
  const ackKeys = () => new Set(frames.filter(frame => frame.direction === 'received' && frame.type === 'stream.reconciled-ack')
    .map(frame => frame.sessionId + ':' + frame.generationId));
  async function awaitReconciliation(before) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const added = [...ackKeys()].filter(key => !before.has(key));
      if (ids.every(id => added.some(key => key.startsWith(id + ':')))) return;
      await page.waitForTimeout(50);
    }
    throw new Error('Stress generation reconciliation timed out');
  }
  await sample('warm baseline');
  for (let cycle = 0; cycle < cycles; cycle++) {
    const before = ackKeys();
    Object.assign(wireStats, { dataFrames: 0, dataBytes: 0, maxDataFrameBytes: 0 });
    for (const sessionId of ids) await post('/api/chat', { session_id: sessionId, content: 'Stress cycle ' + cycle });
    for (const [index, sessionId] of ids.entries()) {
      await deliver(sessionId, { type: 'text', data: `Stress ${cycle} session ${index}\n\n` + '完整内容 bounded text. '.repeat(200) });
    }
    if (cycle === 0) {
      await deliver(ids[3], { type: 'tool_use', data: JSON.stringify({ id: 'native-large-tool', name: 'Bash', input: { command: 'fixture only' } }) });
      await evaluate('globalThis.__nativeAcceptanceServer.postMessage(' + JSON.stringify({ type: 'acceptance-stream',
        sessionId: ids[3], event: { type: 'tool_output', data: '' }, fixtureOutputBytes: 10 * 1024 * 1024 }) + ')');
      await deliver(ids[0], { type: 'text', data: '\n\nForeground after large background output' });
      await page.getByText('Foreground after large background output', { exact: false }).waitFor({ timeout: 10000 });
    }
    const switches = [];
    for (const index of [1, 2, 3, 0]) {
      await page.evaluate(({ href, marker }) => {
        window.__nativeStressPaint = null;
        document.addEventListener('click', () => {
          const start = performance.now();
          function check() {
            if (location.pathname === href && document.body.innerText.includes(marker)) {
              requestAnimationFrame(() => { window.__nativeStressPaint = performance.now() - start; });
            } else if (performance.now() - start < 10000) requestAnimationFrame(check);
          }
          requestAnimationFrame(check);
        }, { capture: true, once: true });
      }, { href: '/chat/' + ids[index], marker: `Stress ${cycle} session ${index}` });
      const switchStart = performance.now();
      await page.locator(`a[href="/chat/${ids[index]}"]`).click();
      await page.getByText(`Stress ${cycle} session ${index}`, { exact: false }).waitFor({ timeout: 10000 });
      const elapsedMs = performance.now() - switchStart;
      await page.waitForFunction(() => window.__nativeStressPaint !== null, undefined, { timeout: 10000 });
      switches.push({ index, elapsedMs, rendererClickToPaintMs: await page.evaluate(() => window.__nativeStressPaint) });
    }
    for (const sessionId of ids) await deliver(sessionId, { type: 'done', data: '' });
    await awaitReconciliation(before);
    await page.waitForTimeout(1000);
    const state = await sample('reconciled cycle ' + cycle);
    assert.equal(state.server.sourceControllers, 0, 'All controlled SDK sources must close');
    assert.equal(state.server.retainedGenerations, 0, 'Reconciled generations must be released');
    assert.ok(wireStats.maxDataFrameBytes <= 64 * 1024, 'Data frame exceeds 64 KiB');
    if (cycle === 0) assert.ok(wireStats.dataBytes >= 10 * 1024 * 1024, 'Large output must cross the real socket');
    rounds.push({ cycle, switches, ...wireStats });
    await page.waitForTimeout(5000);
  }
  const animations = await page.evaluate(() => document.getAnimations().map(animation => ({
    playState: animation.playState, timing: animation.effect?.getComputedTiming(),
    target: animation.effect?.target?.outerHTML?.slice(0, 300),
  })));
  const idleStart = await sample('idle start');
  await page.waitForTimeout(10000);
  const idleEnd = await sample('idle end');
  function cpuBetween(first, last) {
    const seconds = (last.elapsedMs - first.elapsedMs) / 1000;
    return last.processes.map(process => {
      const previous = first.processes.find(value => value.pid === process.pid);
      return { type: process.type, name: process.name,
        corePercent: previous ? 100 * (process.cpu.cumulativeCPUUsage - previous.cpu.cumulativeCPUUsage) / seconds : null };
    });
  }
  const idleCPU = cpuBetween(idleStart, idleEnd);
  // Diagnostic intervention in the isolated renderer only, not a product change.
  await page.evaluate(() => document.getAnimations().forEach(animation => animation.pause()));
  await page.waitForTimeout(1000);
  const pausedStart = await sample('paused animations start');
  await page.waitForTimeout(10000);
  const pausedEnd = await sample('paused animations end');
  const idlePausedAnimationCPU = cpuBetween(pausedStart, pausedEnd);
  await page.goto(new URL('/settings', page.url()).href);
  await page.waitForTimeout(2000);
  await sample('settings after renderer navigation reset');
  const report = { durationMs: performance.now() - started, rounds, samples, idleCPU, idlePausedAnimationCPU, animations,
    gpuFeatures: await evaluate("require('electron').app.getGPUFeatureStatus()"),
    scope: 'Bounded cycles reuse four sessions and append real persisted history; cycle zero includes 10 MiB background output. Forced-GC renderer heap and process metrics are diagnostic, not a leak-free or thermal certification. Final full navigation drops renderer caches.' };
  await writeFile(path.join(profile, 'stress-report.json'), JSON.stringify(report, null, 2));
  await cdp.detach();
  return report;
}
