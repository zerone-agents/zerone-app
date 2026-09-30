import type { AuthorizationContext, OperationReceipt } from '@zerone-agent/agent-sdk/store';

export type SessionBinding = { appSessionId: string; sessionId: string; rootSessionId: string };
export type LeaseGrant = { rootSessionId: string; auth: AuthorizationContext; expiresAtMs: number };
export type ForkAttemptAuthorization = {
  attemptId: string; operationId: string; fingerprint: string;
  sourceSessionId: string; source: LeaseGrant;
  targetSessionId: string; target: LeaseGrant;
};
export type MessageIdentity = { sessionId: string; branchId: string; messageId: string; recordId: string };
export type MessageWriteResult = { identity: MessageIdentity; receipt: OperationReceipt };
export type GenerationKey = { appSessionId: string; generationId: string };
export type RecoveryOutcome = 'handed-off' | 'committed' | 'conflict' | 'unknown' | 'recycled' | 'interrupted';
