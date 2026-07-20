import type { SSEEvent, MessageContentBlock } from '@/types';
import {
  addMessage,
  updateSdkSessionId,
  updateSessionModel,
  syncSdkTasks,
} from '../../db';
import { getSdkResultErrorMessage, isSdkResultError } from '../../error-classifier';
import type { ConversationResult, ConsumeStreamOptions, PermissionRequestInfo } from './types';

function handleTextEvent(
  event: SSEEvent,
  currentText: string,
  previewText: string,
  onPartialText?: (fullText: string) => void,
): { currentText: string; previewText: string } {
  currentText += event.data;
  if (onPartialText) {
    previewText += event.data;
    try { onPartialText(previewText); } catch { /* non-critical */ }
  }
  return { currentText, previewText };
}

function handleToolUseEvent(
  event: SSEEvent,
  currentText: string,
  contentBlocks: MessageContentBlock[],
  onToolEvent?: (e: { type: 'tool_use'; id: string; name: string } | { type: 'tool_result'; tool_use_id: string; is_error: boolean }) => void,
): string {
  if (currentText.trim()) {
    contentBlocks.push({ type: 'text', text: currentText });
    currentText = '';
  }
  try {
    const toolData = JSON.parse(event.data);
    contentBlocks.push({
      type: 'tool_use',
      id: toolData.id,
      name: toolData.name,
      input: toolData.input,
    });
    if (onToolEvent) {
      try { onToolEvent({ type: 'tool_use', id: toolData.id, name: toolData.name }); } catch { /* non-critical */ }
    }
  } catch { /* skip */ }
  return currentText;
}

function handleToolResultEvent(
  event: SSEEvent,
  contentBlocks: MessageContentBlock[],
  seenToolResultIds: Set<string>,
  onToolEvent?: (e: { type: 'tool_use'; id: string; name: string } | { type: 'tool_result'; tool_use_id: string; is_error: boolean }) => void,
): void {
  try {
    const resultData = JSON.parse(event.data);
    const newBlock = {
      type: 'tool_result' as const,
      tool_use_id: resultData.tool_use_id,
      content: resultData.content,
      is_error: resultData.is_error || false,
    };
    if (seenToolResultIds.has(resultData.tool_use_id)) {
      const idx = contentBlocks.findIndex(
        (b) => b.type === 'tool_result' && 'tool_use_id' in b && b.tool_use_id === resultData.tool_use_id
      );
      if (idx >= 0) contentBlocks[idx] = newBlock;
    } else {
      seenToolResultIds.add(resultData.tool_use_id);
      contentBlocks.push(newBlock);
    }
    if (onToolEvent) {
      try { onToolEvent({ type: 'tool_result', tool_use_id: resultData.tool_use_id, is_error: resultData.is_error || false }); } catch { /* non-critical */ }
    }
  } catch { /* skip */ }
}

function handlePermissionRequestEvent(
  event: SSEEvent,
  permissionRequests: PermissionRequestInfo[],
  onPermissionRequest?: (perm: PermissionRequestInfo) => Promise<void>,
): void {
  try {
    const permData = JSON.parse(event.data);
    const perm: PermissionRequestInfo = {
      permissionRequestId: permData.permissionRequestId,
      toolName: permData.toolName,
      toolInput: permData.toolInput,
      suggestions: permData.suggestions,
    };
    permissionRequests.push(perm);
    if (onPermissionRequest) {
      onPermissionRequest(perm).catch((err) => {
        console.error('[conversation-engine] Failed to forward permission request:', err);
      });
    }
  } catch (err) {
    console.error('[conversation-engine] Failed to parse permission_request event:', err instanceof Error ? err.message : err);
  }
}

function handleStatusEvent(event: SSEEvent, sessionId: string): string | null {
  let capturedSdkSessionId: string | null = null;
  try {
    const statusData = JSON.parse(event.data);
    if (statusData.session_id) {
      capturedSdkSessionId = statusData.session_id;
      updateSdkSessionId(sessionId, statusData.session_id);
    }
    if (statusData.model) {
      updateSessionModel(sessionId, statusData.model);
    }
  } catch { /* skip */ }
  return capturedSdkSessionId;
}

function handleTaskUpdateEvent(event: SSEEvent): void {
  try {
    const taskData = JSON.parse(event.data);
    if (taskData.session_id && taskData.todos) {
      syncSdkTasks(taskData.session_id, taskData.todos);
    }
  } catch { /* skip */ }
}

function handleErrorEvent(event: SSEEvent): { hasError: boolean; errorMessage: string } {
  let errorMessage = '';
  try {
    const errObj = JSON.parse(event.data);
    errorMessage = errObj.userMessage || errObj._formattedMessage || errObj.message || event.data;
  } catch {
    errorMessage = event.data || 'Unknown error';
  }
  return { hasError: true, errorMessage };
}

function handleResultEvent(
  event: SSEEvent,
  sessionId: string,
): { hasError: boolean; errorMessage: string; sdkSessionId: string | null } {
  let hasError = false;
  let errorMessage = '';
  let capturedSdkSessionId: string | null = null;
  try {
    const resultData = JSON.parse(event.data);
    if (isSdkResultError(resultData) && resultData.subtype) {
      hasError = true;
      errorMessage = resultData.errors?.join('\n') || getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
    }
    if (resultData.session_id) {
      capturedSdkSessionId = resultData.session_id;
      updateSdkSessionId(sessionId, resultData.session_id);
    }
  } catch { /* skip */ }
  return { hasError, errorMessage, sdkSessionId: capturedSdkSessionId };
}

function flushContentBlocks(contentBlocks: MessageContentBlock[], sessionId: string): void {
  if (contentBlocks.length === 0) return;

  const hasStructuredBlocks = contentBlocks.some(
    (b) => b.type === 'tool_use' || b.type === 'tool_result' || b.type === 'reasoning'
  );
  const content = hasStructuredBlocks
    ? JSON.stringify(contentBlocks)
    : contentBlocks
      .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n\n')
      .trim();

  if (content) {
    addMessage(sessionId, 'assistant', content);
  }
}

export async function consumeStream(options: ConsumeStreamOptions): Promise<ConversationResult> {
  const { stream, sessionId, callbacks } = options;
  const onPermissionRequest = callbacks?.onPermissionRequest;
  const onPartialText = callbacks?.onPartialText;
  const onToolEvent = callbacks?.onToolEvent;

  const reader = stream.getReader();
  const contentBlocks: MessageContentBlock[] = [];
  let currentText = '';
  let previewText = '';
  let hasError = false;
  let errorMessage = '';
  const seenToolResultIds = new Set<string>();
  const permissionRequests: PermissionRequestInfo[] = [];
  let capturedSdkSessionId: string | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const lines = value.split('\n');
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;

        let event: SSEEvent;
        try {
          event = JSON.parse(line.slice(6));
        } catch {
          continue;
        }

        switch (event.type) {
          case 'text': {
            const result = handleTextEvent(event, currentText, previewText, onPartialText);
            currentText = result.currentText;
            previewText = result.previewText;
            break;
          }

          case 'tool_use_pending':
            break;

          case 'tool_use': {
            currentText = handleToolUseEvent(event, currentText, contentBlocks, onToolEvent);
            break;
          }

          case 'tool_result': {
            handleToolResultEvent(event, contentBlocks, seenToolResultIds, onToolEvent);
            break;
          }

          case 'permission_request': {
            handlePermissionRequestEvent(event, permissionRequests, onPermissionRequest);
            break;
          }

          case 'status': {
            const statusResult = handleStatusEvent(event, sessionId);
            if (statusResult) capturedSdkSessionId = statusResult;
            break;
          }

          case 'task_update': {
            handleTaskUpdateEvent(event);
            break;
          }

          case 'error': {
            const errResult = handleErrorEvent(event);
            hasError = errResult.hasError;
            errorMessage = errResult.errorMessage;
            break;
          }

          case 'result': {
            const resResult = handleResultEvent(event, sessionId);
            if (resResult.hasError) {
              hasError = true;
              errorMessage = resResult.errorMessage;
            }
            if (resResult.sdkSessionId) capturedSdkSessionId = resResult.sdkSessionId;
            break;
          }
        }
      }
    }

    if (currentText.trim()) {
      contentBlocks.push({ type: 'text', text: currentText });
    }

    flushContentBlocks(contentBlocks, sessionId);

    const responseText = contentBlocks
      .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();

    return {
      responseText,
      hasError,
      errorMessage,
      permissionRequests,
      sdkSessionId: capturedSdkSessionId,
    };
  } catch (e) {
    if (currentText.trim()) {
      contentBlocks.push({ type: 'text', text: currentText });
    }
    flushContentBlocks(contentBlocks, sessionId);

    const isAbort = e instanceof DOMException && e.name === 'AbortError'
      || e instanceof Error && e.name === 'AbortError';

    return {
      responseText: '',
      hasError: true,
      errorMessage: isAbort ? 'Task stopped by user' : (e instanceof Error ? e.message : 'Stream consumption error'),
      permissionRequests,
      sdkSessionId: capturedSdkSessionId,
    };
  }
}
