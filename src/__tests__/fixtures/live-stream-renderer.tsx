import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MessageList } from '../../components/chat/MessageList';
import { I18nProvider } from '../../components/layout/I18nProvider';
import { LiveStreamSync } from '../../lib/live-stream/sync-client';
import { encodeDeltaBatches, encodeRuntimeEvent } from '../../lib/live-stream/event-codec';
import { FOUR_SESSION_IDS, fourSessionEvents } from './four-session-stream';
import type { AgentRuntimeEvent, SessionStreamSnapshot } from '../../types';

const metrics = { publications: 0, commits: 0, acceptedFrames: 0, maxFrameBytes: 0, notifications: 0, acknowledgements: 0 };
const epochs = new Map<string, string>();
const sequences = new Map<string, number>();
let updateView: (snapshot: SessionStreamSnapshot) => void = () => {};
const sync = new LiveStreamSync({
  sendControl(message) {
    if (Reflect.get(message, 'type') === 'stream.signal-ack') metrics.acknowledgements++;
  },
  sendData(message) {
    if (Reflect.get(message, 'type') === 'stream.data-subscribe') {
      epochs.set(Reflect.get(message, 'sessionId'), Reflect.get(message, 'subscriptionEpoch'));
    }
  },
  onView(_identity, snapshot) { metrics.publications++; updateView(snapshot); },
  onSummary() {},
  onNotification() { metrics.notifications++; },
  reconcile: async proof => proof,
  onProtocolError(reason) { throw new Error(reason); },
});

function deliver(sessionId: string, event: AgentRuntimeEvent) {
  const generationId = `${sessionId}-generation`;
  const firstSeq = (sequences.get(sessionId) ?? 0) + 1;
  const canonical = encodeRuntimeEvent({ ...event, projectionClock: { id: `${generationId}:${firstSeq}`, time: firstSeq } }, generationId, 1, firstSeq);
  for (const batch of encodeDeltaBatches(canonical, { sessionId, generationId, subscriptionEpoch: epochs.get(sessionId)! })) {
    const serialized = JSON.stringify(batch);
    metrics.maxFrameBytes = Math.max(metrics.maxFrameBytes, new TextEncoder().encode(serialized).byteLength);
    // Exercise the actual wire decoder, not shared object identity.
    if (!sync.acceptData(JSON.parse(serialized))) throw new Error('Fixture batch rejected');
    metrics.acceptedFrames++;
  }
  sequences.set(sessionId, canonical.at(-1)!.seq);
}
const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const harness = {
  metrics: () => ({ ...metrics }),
  async interrupt() {
    const sessionId = FOUR_SESSION_IDS[0];
    sync.acceptControl({ type: 'stream.generation-inventory', sessionId, inventoryRevision: 2,
      activeGeneration: { generationId: `${sessionId}-generation`, startedAt: 1, state: 'interrupted',
        interruptedAt: Date.now(), headSeq: null, persistedProof: null }, unreconciledGenerations: [] });
    await painted();
  },
  async seed() {
    for (const { sessionId, event } of fourSessionEvents()) {
      if (event.type !== 'done') deliver(sessionId, event);
    }
    await painted();
  },
  async background() {
    for (let round = 0; round < 30; round++) {
      for (const sessionId of FOUR_SESSION_IDS.slice(1)) deliver(sessionId, { type: 'text', data: `background ${round}\n` });
    }
    await painted();
  },
  async select(sessionId: string) {
    const start = performance.now();
    sync.setForeground(sessionId);
    await painted();
    return performance.now() - start;
  },
  permission() {
    const sessionId = FOUR_SESSION_IDS[3];
    const now = Date.now();
    const signal = { type: 'stream.signal', sessionId, generationId: `${sessionId}-generation`, eventId: 'permission-fixture',
      eventSeq: sequences.get(sessionId)!, kind: 'permission', action: 'requested', emittedAt: now, deliveryDeadlineAt: now + 250,
      summary: { phase: 'active', pendingPermission: true, pendingQuestions: 0 } };
    if (!sync.acceptControl(signal) || !sync.acceptControl(signal)) throw new Error('Fixture signal rejected');
  },
  document(sessionId: string) {
    const document = sync.getDocument({ sessionId, generationId: `${sessionId}-generation` })!;
    const snapshot = document.view();
    return { content: snapshot.streamingContent, toolOutputLength: snapshot.streamingToolOutput.length,
      appliedSeq: document.appliedSeq, expectedSeq: sequences.get(sessionId) };
  },
  dispose() { sync.dispose(); },
};
declare global { interface Window { streamRendererFixture: typeof harness } }

function Fixture() {
  const [snapshot, setSnapshot] = useState<SessionStreamSnapshot | null>(null);
  useLayoutEffect(() => { metrics.commits++; });
  useLayoutEffect(() => {
    updateView = setSnapshot;
    sync.setSessions(FOUR_SESSION_IDS);
    sync.setForeground(FOUR_SESSION_IDS[0]);
    sync.controlOpened(); sync.dataOpened();
    for (const sessionId of FOUR_SESSION_IDS) sync.acceptControl({ type: 'stream.generation-inventory', sessionId, inventoryRevision: 1,
      activeGeneration: { generationId: `${sessionId}-generation`, startedAt: 1, state: 'running', headSeq: null, persistedProof: null },
      unreconciledGenerations: [] });
    window.streamRendererFixture = harness;
    return () => sync.dispose();
  }, []);
  return <I18nProvider><div style={{ display: 'flex', flexDirection: 'column', height: 600, width: 840 }}>
    <MessageList messages={[]} streamingBlocks={snapshot?.streamingBlocks ?? []} streamSnapshot={snapshot}
      isStreaming={snapshot?.phase === 'active'} onRollback={() => {}} />
  </div></I18nProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
