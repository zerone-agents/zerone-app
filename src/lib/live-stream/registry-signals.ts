import type { SessionStreamSnapshot } from '@/types';
import type { RuntimeStreamEvent } from '../stream-registry/types';
import type { SessionStreamSummary, StreamSignal } from './protocol';
import { CONTROL_ACK_TIMEOUT_MS } from './control-delivery';
import { getStreamSignalError } from './signal-error';

/** Retains actionable state independently of the byte/age-bounded content replay log. */
export class RegistrySignals {
  private retained = new Map<string, StreamSignal>();

  private summary(snapshot: SessionStreamSnapshot): SessionStreamSummary {
    const phase = snapshot.phase === 'reconnecting' ? 'active' : snapshot.phase;
    return { phase, pendingPermission: phase === 'active' && !!snapshot.pendingPermission,
      pendingQuestions: phase === 'active' ? snapshot.pendingQuestions.length : 0 };
  }

  observe(sessionId: string, event: RuntimeStreamEvent, snapshot: SessionStreamSnapshot, terminal: boolean): StreamSignal | null {
    const type = event.event.type;
    const observedFailure = type === 'error' || (type === 'result' && !!snapshot.error);
    const terminalNotice = terminal || observedFailure || type === 'done' || type === 'stopped';
    const kind = terminalNotice ? (snapshot.phase === 'error' || snapshot.error ? 'failed' : 'completed')
      : type === 'permission_request' || type === 'permission_resolved' ? 'permission'
        : type === 'user_question' || type === 'question_resolved' ? 'question' : null;
    if (!kind) return null;
    const summary = this.summary(snapshot);
    if (terminalNotice) {
      summary.phase = kind === 'failed' ? 'error' : type === 'stopped' || snapshot.phase === 'stopped' ? 'stopped' : 'completed';
      summary.pendingPermission = false;
      summary.pendingQuestions = 0;
    }
    const emittedAt = Date.now();
    const signal: StreamSignal = {
      type: 'stream.signal', sessionId, generationId: event.generationId,
      eventId: `${event.generationId}:${terminalNotice ? 'terminal' : event.seq}`, eventSeq: event.seq, kind,
      action: terminalNotice ? 'terminal' : type.endsWith('_resolved') ? 'resolved' : 'requested',
      emittedAt, deliveryDeadlineAt: emittedAt + CONTROL_ACK_TIMEOUT_MS, summary,
      preview: kind === 'permission' ? [snapshot.pendingPermission?.toolName, snapshot.pendingPermission?.description].filter(Boolean).join(': ').slice(0, 512)
        : kind === 'question' ? (typeof snapshot.pendingQuestions.at(-1)?.question === 'string' ? snapshot.pendingQuestions.at(-1)!.question.slice(0, 512) : undefined)
          : undefined,
      failure: kind === 'failed' ? getStreamSignalError(snapshot) : undefined,
    };
    // The UI summary represents current actionable state; resolved requests do not replay on reconnect.
    if (terminalNotice) {
      this.retained.clear();
      this.retained.set('terminal', signal);
    } else if (kind === 'permission') {
      if (summary.pendingPermission && type === 'permission_request') this.retained.set(kind, signal);
      else if (!summary.pendingPermission) this.retained.delete(kind);
    } else {
      const pending = new Set(snapshot.pendingQuestions.map(question => `question:${question.questionId}`));
      for (const key of this.retained.keys()) {
        if (key.startsWith('question:') && !pending.has(key)) this.retained.delete(key);
      }
      if (type === 'user_question') {
        try {
          const { questionId } = JSON.parse(event.event.data) as { questionId?: string };
          if (questionId && pending.has(`question:${questionId}`)) this.retained.set(`question:${questionId}`, signal);
        } catch { return null; }
      }
    }
    return signal;
  }

  current(snapshot: SessionStreamSnapshot): StreamSignal[] {
    const emittedAt = Date.now();
    return [...this.retained.values()].map(signal => ({
      ...structuredClone(signal), summary: signal.action === 'terminal' ? { ...signal.summary } : this.summary(snapshot),
      emittedAt, deliveryDeadlineAt: emittedAt + CONTROL_ACK_TIMEOUT_MS,
    }));
  }
}
