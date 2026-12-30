import type {
  ShutdownProceedPromptPayload,
  ShutdownPromptPayload,
  ShutdownResponseDecision,
} from '../src/types/electron';

export type ShutdownPendingPrompt =
  | { kind: 'confirm'; payload: ShutdownPromptPayload }
  | { kind: 'proceed'; payload: ShutdownProceedPromptPayload };

type ActiveWaiter =
  | {
      kind: 'confirm';
      payload: ShutdownPromptPayload;
      resolve: (decision: ShutdownResponseDecision) => void;
    }
  | {
      kind: 'proceed';
      payload: ShutdownProceedPromptPayload;
      resolve: (choice: 'proceed' | 'cancel') => void;
    };

export type SendPromptFn = (channel: 'shutdown:prompt' | 'shutdown:proceed-prompt', payload: unknown) => void;

/**
 * Coordinates shutdown confirmation prompts between Electron main and renderer.
 * - Supports renderer pull (`getPending`) and `did-finish-load` resend so
 *   prompts arriving before `AppShell` mounts or across reloads are never lost.
 * - Resolves fail-closed (`cancel`) when the window closes, is destroyed, or
 *   the render process crashes, preventing indefinite hangs.
 */
export class ShutdownPromptBroker {
  private active: ActiveWaiter | null = null;

  getPending(): ShutdownPendingPrompt | null {
    if (!this.active) return null;
    if (this.active.kind === 'confirm') {
      return { kind: 'confirm', payload: this.active.payload };
    }
    return { kind: 'proceed', payload: this.active.payload };
  }

  requestConfirm(payload: ShutdownPromptPayload, send: SendPromptFn): Promise<ShutdownResponseDecision> {
    if (this.active) {
      this.cancelForWindowInvalidated();
    }
    return new Promise((resolve) => {
      this.active = { kind: 'confirm', payload, resolve };
      send('shutdown:prompt', payload);
    });
  }

  requestProceed(payload: ShutdownProceedPromptPayload, send: SendPromptFn): Promise<'proceed' | 'cancel'> {
    if (this.active) {
      this.cancelForWindowInvalidated();
    }
    return new Promise((resolve) => {
      this.active = { kind: 'proceed', payload, resolve };
      send('shutdown:proceed-prompt', payload);
    });
  }

  resendPending(send: SendPromptFn): boolean {
    if (!this.active) return false;
    if (this.active.kind === 'confirm') {
      send('shutdown:prompt', this.active.payload);
    } else {
      send('shutdown:proceed-prompt', this.active.payload);
    }
    return true;
  }

  resolveConfirm(decision: ShutdownResponseDecision): boolean {
    if (!this.active || this.active.kind !== 'confirm') return false;
    if (this.active.payload.shutdownId !== decision.shutdownId) return false;
    if (this.active.payload.promptId !== decision.promptId) return false;
    const waiter = this.active;
    this.active = null;
    waiter.resolve(decision);
    return true;
  }

  resolveProceed(payload: { promptId: string; shutdownId: string; choice: 'proceed' | 'cancel' }): boolean {
    if (!this.active || this.active.kind !== 'proceed') return false;
    if (this.active.payload.shutdownId !== payload.shutdownId) return false;
    if (this.active.payload.promptId !== payload.promptId) return false;
    const waiter = this.active;
    this.active = null;
    waiter.resolve(payload.choice);
    return true;
  }

  /** Fail-closed cleanup when the window closes or its render process dies. */
  cancelForWindowInvalidated(): boolean {
    if (!this.active) return false;
    const waiter = this.active;
    this.active = null;
    if (waiter.kind === 'confirm') {
      waiter.resolve({
        promptId: waiter.payload.promptId,
        shutdownId: waiter.payload.shutdownId,
        action: 'cancel',
        approvedKeys: [],
        vetoedKeys: [],
        allowAutoResume: false,
      });
    } else {
      // Returning 'cancel' on write-failure choice triggers `sendShutdownAbort`,
      // restoring server gate to `open` with zero interruptions.
      waiter.resolve('cancel');
    }
    return true;
  }
}
