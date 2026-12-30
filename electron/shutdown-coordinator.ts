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
  /** Account pinned before candidate fetch; null explicitly means unauthorized drain. */
  accountKey?: string | null;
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
    /** Explicit account key (null disables auto-resume ownership), never refilled on switch. */
    accountKey?: string | null;
    proceedWithoutAutoResume?: boolean;
    deferActivation?: boolean;
  }) => Promise<ShutdownCallResult>;
  finalizeShutdownBatch?: (payload: {
    shutdownId: string;
    finalIntent: ShutdownIntent;
    fromVersion: string;
    status: 'completed' | 'degraded';
  }) => Promise<{ activated: boolean }>;
  sendShutdownAbort: (shutdownId: string) => Promise<void>;
  canInstallUpdate?: () => Promise<boolean> | boolean;
  onInstallFailureFallback?: (error: unknown) => Promise<void> | void;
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
  batchActivated?: boolean;
  alreadyInProgress: boolean;
  error?: string;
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
  private frozenIntent: ShutdownIntent | null = null;
  private vetoedKeys: Set<string> = new Set();
  private finalActionExecuted = false;
  /**
   * Authorization snapshot frozen ONCE per shutdownId. Intent escalation
   * (quit -> restart / update_install) NEVER re-runs confirmation or changes
   * the pinned account/auto-resume authorization, even if the account switched
   * while the first candidate fetch was in flight.
   */
  private decisionSnapshot: { shutdownId: string; decision: ShutdownConfirmationDecision } | null = null;

  constructor(private readonly deps: ShutdownCoordinatorDeps) {}

  getState(): ShutdownCoordinatorState {
    return this.state;
  }

  getActiveIntent(): ShutdownIntent | null {
    return this.frozenIntent ?? this.activeIntent;
  }

  isRunning(): boolean {
    return this.inFlightPromise !== null;
  }

  isExiting(): boolean {
    return this.state === 'exiting';
  }

  private resetState(): void {
    this.inFlightPromise = null;
    this.activeShutdownId = null;
    this.activeIntent = null;
    this.frozenIntent = null;
    this.vetoedKeys = new Set();
    this.finalActionExecuted = false;
    this.decisionSnapshot = null;
    this.state = 'idle';
  }

  private escalateIntent(incoming: ShutdownIntent): ShutdownIntent {
    // Once final intent is frozen before stopping services, refuse mutation.
    if (this.frozenIntent) return this.frozenIntent;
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
      // Strictly monotonic intent escalation only before freeze; never starts
      // a second flow or sends a duplicate `/api/chat/shutdown`.
      this.escalateIntent(input.intent);
      return this.inFlightPromise.then((outcome) => ({
        ...outcome,
        intent: this.frozenIntent ?? this.activeIntent ?? outcome.intent,
        alreadyInProgress: true,
      }));
    }

    const shutdownId = this.deps.createId();
    this.activeShutdownId = shutdownId;
    this.activeIntent = input.intent;
    this.frozenIntent = null;
    this.vetoedKeys = new Set();
    this.finalActionExecuted = false;
    this.decisionSnapshot = null;

    const promise = this.runFlow(shutdownId, input.source).then(
      (outcome) => {
        if (outcome.aborted || this.state !== 'exiting') {
          this.resetState();
        }
        return outcome;
      },
      (error) => {
        // Explicit cleanup on failure so subsequent requests NEVER reuse a
        // rejected promise or stay stuck in `exiting`.
        this.resetState();
        throw error;
      },
    );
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
    let accountKey: string | null | undefined;

    if (this.deps.confirmShutdown) {
      this.state = 'awaiting_confirmation';
      const promptedIntent = this.activeIntent ?? 'quit';
      // Freeze the authorization decision exactly once per shutdownId.
      // A concurrent intent escalation while confirmation/candidate-fetch is
      // in flight MUST reuse this snapshot verbatim (including an unauthorized
      // account-missing/mismatch result); it must never re-evaluate under a
      // newly switched account.
      let decision: ShutdownConfirmationDecision;
      if (this.decisionSnapshot?.shutdownId === shutdownId) {
        decision = this.decisionSnapshot.decision;
      } else {
        decision = await this.deps.confirmShutdown({
          shutdownId,
          intent: promptedIntent,
          source,
          fromVersion,
        });
        this.decisionSnapshot = { shutdownId, decision };
      }
      // Preserve explicit vetoes even if intent escalated while waiting.
      for (const vetoed of decision.vetoedKeys) {
        this.vetoedKeys.add(this.keyString(vetoed));
      }
      if (decision.action === 'cancel') {
        this.state = 'idle';
        return {
          shutdownId,
          intent: this.activeIntent ?? promptedIntent,
          aborted: true,
          drained: false,
          intentPersisted: false,
          alreadyInProgress: false,
        };
      }
      vetoedKeys = [...decision.vetoedKeys];
      approvedKeys = decision.approvedKeys.filter(ref => !this.vetoedKeys.has(this.keyString(ref)));
      allowAutoResume = decision.allowAutoResume;
      accountKey = decision.accountKey;
    }

    const requestSentIntent = this.activeIntent ?? 'quit';

    // Preflight installability BEFORE sending `/api/chat/shutdown` so a
    // non-installable update never enters `draining` or locks the server gate.
    if (requestSentIntent === 'update_install' && this.deps.canInstallUpdate) {
      const installable = await this.deps.canInstallUpdate();
      if (!installable) {
        this.state = 'idle';
        return {
          shutdownId,
          intent: requestSentIntent,
          aborted: true,
          drained: false,
          intentPersisted: false,
          batchActivated: false,
          alreadyInProgress: false,
          error: 'UPDATE_NOT_INSTALLABLE',
        };
      }
    }

    this.state = 'persisting_intent';
    let callResult = await this.deps.sendShutdownRequest({
      shutdownId,
      intent: requestSentIntent,
      source,
      fromVersion,
      approvedGenerationKeys: approvedKeys,
      vetoedGenerationKeys: vetoedKeys,
      allowAutoResume,
      accountKey,
      deferActivation: true,
    });

    if (callResult.aborted === true) {
      this.state = 'idle';
      return {
        shutdownId,
        intent: requestSentIntent,
        aborted: true,
        drained: false,
        intentPersisted: false,
        alreadyInProgress: false,
      };
    }

    if (callResult.requiresUserChoice) {
      const choice = this.deps.confirmProceedWithoutAutoResume
        ? await this.deps.confirmProceedWithoutAutoResume({
            shutdownId,
            intent: this.activeIntent ?? requestSentIntent,
          })
        : 'proceed';
      if (choice === 'cancel') {
        await this.deps.sendShutdownAbort(shutdownId);
        this.state = 'idle';
        return {
          shutdownId,
          intent: this.activeIntent ?? requestSentIntent,
          aborted: true,
          drained: false,
          intentPersisted: false,
          alreadyInProgress: false,
        };
      }
      this.state = 'draining';
      callResult = await this.deps.sendShutdownRequest({
        shutdownId,
        intent: this.activeIntent ?? requestSentIntent,
        source,
        fromVersion,
        approvedGenerationKeys: [],
        vetoedGenerationKeys: vetoedKeys,
        allowAutoResume: false,
        accountKey: null,
        proceedWithoutAutoResume: true,
        deferActivation: true,
      });
      if (callResult.aborted === true) {
        this.state = 'idle';
        return {
          shutdownId,
          intent: this.activeIntent ?? requestSentIntent,
          aborted: true,
          drained: false,
          intentPersisted: false,
          alreadyInProgress: false,
        };
      }
    } else {
      this.state = 'draining';
    }

    // Freeze the final exit action BEFORE activation and stopping services.
    let frozenIntent = this.activeIntent ?? requestSentIntent;

    // If a late `update_install` escalation arrived after draining started and
    // is NOT installable, retain the original executable intent rather than
    // leaving the server stranded in `draining`.
    if (frozenIntent === 'update_install' && frozenIntent !== requestSentIntent && this.deps.canInstallUpdate) {
      const installable = await this.deps.canInstallUpdate();
      if (!installable) {
        frozenIntent = requestSentIntent;
      }
    }
    this.frozenIntent = frozenIntent;

    // Activate batch ONLY after final intent is frozen and consistent with DB.
    // If a late escalation changed intent (e.g. restart -> update_install) and
    // finalize fails or is unavailable, fail closed with `activated = false`.
    let batchActivated = false;
    if (callResult.intentPersisted && allowAutoResume) {
      if (this.deps.finalizeShutdownBatch) {
        try {
          const finalized = await this.deps.finalizeShutdownBatch({
            shutdownId,
            finalIntent: frozenIntent,
            fromVersion,
            status: callResult.drained ? 'completed' : 'degraded',
          });
          batchActivated = finalized.activated;
        } catch {
          batchActivated = false;
        }
      } else if (frozenIntent === requestSentIntent) {
        // Without a separate finalize hook, only matching intent may proceed;
        // mismatched late escalation MUST stay unactivated.
        batchActivated = false;
      }
    }

    this.state = 'stopping_services';
    await this.deps.stopServices();

    this.state = 'exiting';
    this.deps.onEnterExiting();

    if (!this.finalActionExecuted) {
      this.finalActionExecuted = true;
      if (frozenIntent === 'update_install') {
        try {
          await this.deps.executeUpdateInstall();
        } catch (error) {
          if (this.deps.onInstallFailureFallback) {
            await this.deps.onInstallFailureFallback(error);
          }
          throw error;
        }
      } else if (frozenIntent === 'restart') {
        this.deps.executeRestart();
      } else {
        this.deps.executeQuit();
      }
    }

    return {
      shutdownId,
      intent: frozenIntent,
      aborted: false,
      drained: callResult.drained,
      intentPersisted: callResult.intentPersisted,
      batchActivated,
      alreadyInProgress: false,
    };
  }
}
