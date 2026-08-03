import type { AgentRuntimeEvent, FileAttachment } from '@/types';
import type { ChannelBinding } from '../types';

export interface PermissionRequestInfo {
  permissionRequestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  suggestions?: unknown[];
}

export type OnPermissionRequest = (perm: PermissionRequestInfo) => Promise<void>;

export type OnPartialText = (fullText: string) => void;

export type OnToolEvent = (event: { type: 'tool_use'; id: string; name: string } | { type: 'tool_result'; tool_use_id: string; is_error: boolean }) => void;

export interface ConversationResult {
  responseText: string;
  hasError: boolean;
  errorMessage: string;
  permissionRequests: PermissionRequestInfo[];
  sdkSessionId: string | null;
}

export interface ProcessMessageCallbacks {
  onPermissionRequest?: OnPermissionRequest;
  onPartialText?: OnPartialText;
  onToolEvent?: OnToolEvent;
}

export interface ProcessMessageOptions {
  binding: ChannelBinding;
  text: string;
  callbacks?: ProcessMessageCallbacks;
  abortSignal?: AbortSignal;
  files?: FileAttachment[];
}

export interface ConsumeStreamOptions {
  stream: ReadableStream<AgentRuntimeEvent>;
  sessionId: string;
  callbacks?: ProcessMessageCallbacks;
}
