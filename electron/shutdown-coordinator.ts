export type ShutdownIntent = 'quit' | 'restart' | 'update_install';

export type ShutdownCoordinatorState =
  | 'idle'
  | 'awaiting_confirmation'
  | 'persisting_intent'
  | 'draining'
  | 'stopping_services'
  | 'exiting';

export const SHUTDOWN_INTENT_PRIORITY: Record<ShutdownIntent, number> = {
  quit: 1,
  restart: 2,
  update_install: 3,
};

export interface GenerationRef {
  processId?: string;
  sessionId: string;
  generationId: string;
}

export interface ShutdownConfirmationDecision {
  action: 'confirm' | 'cancel';
  approvedKeys: GenerationRef[];
  vetoedKeys: GenerationRef[];
  allowAutoResume: boolean;
}

export interface ShutdownCallResult {
  drained: boolean;
  intentPersisted: boolean;
  requiresUserChoice?: boolean;
  aborted?: boolean;
}

export interface ShutdownCoordinatorDeps {
  createId: () => string;
  getAppVersion: () => string;
  confirmShutdown?: (ctx: {
    shutdownId: string;
    intent: ShutdownIntent;
    source: string;
    fromVersion: string;
  }) => Promise<ShutdownConfirmationDecision>;
  confirmProceedWithoutAutoResume?: (ctx: {
    shutdownId: string;
    intent: ShutdownIntent;
  }) => Promise<'proceed' | 'cancel'>;
  sendShutdownRequest: (payload: {
    shutdownId: string;
    intent: ShutdownIntent;
    source: string;
    fromVersion: string;
    approvedGenerationKeys: GenerationRef[];
    vetoedGenerationKeys: GenerationRef[];
    allowAutoResume: boolean;
    proceedWithoutAutoResume?: boolean;
  }) => Promise<ShutdownCallResult>;
  sendShutdownAbort: (shutdownId: string) => Promise<void>;
  stopServices: () => Promise<void>;
  onEnterExiting: () => void;
  executeQuit: () => void;
  executeRestart: () => void;
  executeUpdateInstall: () => Promise<void> | void;
}

export interface ShutdownOutcome {
  shutdownId: string;
  intent: ShutdownIntent;
  aborted: boolean;
  drained: boolean;
  intentPersisted: boolean;
  alreadyInProgress: boolean;
}

/**
 * Single-flight, re-entrant shutdown & controlled-restart state machine.
 * Unifies all 4 Electron exit entrypoints:
 * - updater install (`updater:install`)
 * - explicit restart (`app:restart`)
 * - ordinary quit (`before-quit`)
 * - tray quit (`tray.quit`)
 */
export class ShutdownCoordinator {
  private state: ShutdownCoordinatorState = 'idle';
  private inFlightPromise: Promise<ShutdownOutcome> | null = null;
  private activeShutdownId: string | null = null;
  private activeIntent: ShutdownIntent | null = null;
  private vetoedKeys: Set<string> = new Set();
  private finalActionExecuted = false;

  constructor(private readonly deps: ShutdownCoordinatorDeps) {}

  getState(): ShutdownCoordinatorState {
    return this.state;
  }

  getActiveIntent(): ShutdownIntent | null {
    return this.activeIntent;
  }

  isRunning(): boolean {
    return this.inFlightPromise !== null;
  }

  isExiting(): boolean {
    return this.state === 'exiting';
  }

  private escalateIntent(incoming: ShutdownIntent): ShutdownIntent {
    if (!this.activeIntent) {
      this.activeIntent = incoming;
      return incoming;
    }
    if (SHUTDOWN_INTENT_PRIORITY[incoming] > SHUTDOWN_INTENT_PRIORITY[this.activeIntent]) {
      this.activeIntent = incoming;
    }
    return this.activeIntent;
  }

  requestShutdown(input: { source: string; intent: ShutdownIntent }): Promise<ShutdownOutcome> {
    if (this.inFlightPromise) {
      // Strictly monotonic intent escalation; never starts a second flow or
      // sends a duplicate `/api/chat/shutdown`.
      this.escalateIntent(input.intent);
      return this.inFlightPromise.then((outcome) => ({
        ...outcome,
        intent: this.activeIntent ?? outcome.intent,
        alreadyInProgress: true,
      }));
    }

    const shutdownId = this.deps.createId();
    this.activeShutdownId = shutdownId;
    this.activeIntent = input.intent;
    this.vetoedKeys = new Set();
    this.finalActionExecuted = false;

    const promise = this.runFlow(shutdownId, input.source).finally(() => {
      if (this.state !== 'exiting') {
        this.inFlightPromise = null;
        this.activeShutdownId = null;
        this.activeIntent = null;
        this.vetoedKeys = new Set();
        this.state = 'idle';
      }
    });
    this.inFlightPromise = promise;
    return promise;
  }

  private keyString(ref: GenerationRef): string {
    return `${ref.processId ?? ''}::${ref.sessionId}::${ref.generationId}`;
  }

  private async runFlow(shutdownId: string, source: string): Promise<ShutdownOutcome> {
    const fromVersion = this.deps.getAppVersion();
    let approvedKeys: GenerationRef[] = [];
    let vetoedKeys: GenerationRef[] = [];
    let allowAutoResume = false;

    if (this.deps.confirmShutdown) {
      this.state = 'awaiting_confirmation';
      const decision = await this.deps.confirmShutdown({
        shutdownId,
        intent: this.activeIntent ?? 'quit',
        source,
        fromVersion,
      });
      if (decision.action === 'cancel') {
        this.state = 'idle';
        return {
          shutdownId,
          intent: this.activeIntent ?? 'quit',
          aborted: true,
          drained: false,
          intentPersisted: false,
          alreadyInProgress: false,
        };
      }
      // Track explicitly vetoed keys so no later escalation can re-check them.
      for (const vetoed of decision.vetoedKeys) {
        this.vetoedKeys.add(this.keyString(vetoed));
      }
      vetoedKeys = decision.vetoedKeys;
      approvedKeys = decision.approvedKeys.filter(ref => !this.vetoedKeys.has(this.keyString(ref)));
      allowAutoResume = decision.allowAutoResume;
    }

    this.state = 'persisting_intent';
    let callResult = await this.deps.sendShutdownRequest({
      shutdownId,
      intent: this.activeIntent ?? 'quit',
      source,
      fromVersion,
      approvedGenerationKeys: approvedKeys,
      vetoedGenerationKeys: vetoedKeys,
      allowAutoResume,
    });

    if (callResult.requiresUserChoice) {
      const choice = this.deps.confirmProceedWithoutAutoResume
        ? await this.deps.confirmProceedWithoutAutoResume({
            shutdownId,
            intent: this.activeIntent ?? 'quit',
          })
        : 'proceed';
      if (choice === 'cancel') {
        await this.deps.sendShutdownAbort(shutdownId);
        this.state = 'idle';
        return {
          shutdownId,
          intent: this.activeIntent ?? 'quit',
          aborted: true,
          drained: false,
          intentPersisted: false,
          alreadyInProgress: false,
        };
      }
      this.state = 'draining';
      callResult = await this.deps.sendShutdownRequest({
        shutdownId,
        intent: this.activeIntent ?? 'quit',
        source,
        fromVersion,
        approvedGenerationKeys: [],
        vetoedGenerationKeys: vetoedKeys,
        allowAutoResume: false,
        proceedWithoutAutoResume: true,
      });
    } else {
      this.state = 'draining';
    }

    this.state = 'stopping_services';
    await this.deps.stopServices();

    this.state = 'exiting';
    this.deps.onEnterExiting();

    const finalIntent = this.activeIntent ?? 'quit';
    if (!this.finalActionExecuted) {
      this.finalActionExecuted = true;
      if (finalIntent === 'update_install') {
        await this.deps.executeUpdateInstall();
      } else if (finalIntent === 'restart') {
        this.deps.executeRestart();
      } else {
        this.deps.executeQuit();
      }
    }

    return {
      shutdownId,
      intent: finalIntent,
      aborted: false,
      drained: callResult.drained,
      intentPersisted: callResult.intentPersisted,
      alreadyInProgress: false,
    };
  }
}
