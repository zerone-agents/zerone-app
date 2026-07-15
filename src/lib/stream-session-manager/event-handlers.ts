import { showToast } from '@/hooks/useToast';
import { normalizeUserQuestionOptions } from '@/lib/user-question-options';
import type { SSECallbacks } from '@/hooks/useSSEStream';
import type { ActiveStream, StartStreamParams } from './stream-blocks';
import type { SessionStreamSnapshot } from '@/types';
import {
  applyUsage,
  emit,
  updateOrAppendTextBlock,
  updateOrAppendChildTextBlock,
  insertToolUseBlock,
  insertPendingToolUseBlock,
  insertChildToolUseBlock,
  insertChildToolResultBlock,
  insertToolResultBlock,
  markChildTaskDone,
  updateOrCreateCompactBlock,
  handleRetry,
  clearRetryBannerIfAny,
} from './stream-blocks';

export interface EventHandlerParams {
  stream: ActiveStream;
  params: StartStreamParams;
  markActive: () => void;
  onStop?: () => void;
}

export function createEventHandlers(deps: EventHandlerParams): SSECallbacks {
  const { stream, params, markActive } = deps;

  return {
    onText: (accumulated, parentToolUseId, taskIndex, taskDescription) => {
      markActive();
      if (parentToolUseId) {
        updateOrAppendChildTextBlock(stream, parentToolUseId, 'text', accumulated, taskIndex, taskDescription);
      } else {
        clearRetryBannerIfAny(stream);
        stream.accumulatedText = accumulated;
        updateOrAppendTextBlock(stream, 'text', accumulated);
      }
      emit(stream, 'snapshot-updated');
    },
    onReasoning: (acc, parentToolUseId, taskIndex, taskDescription) => {
      markActive();
      if (parentToolUseId) {
        updateOrAppendChildTextBlock(stream, parentToolUseId, 'reasoning', acc, taskIndex, taskDescription);
      } else {
        stream.accumulatedReasoning = acc;
        updateOrAppendTextBlock(stream, 'reasoning', acc);
      }
      emit(stream, 'snapshot-updated');
    },
    onToolUse: (tool) => {
      markActive();
      if (tool.parent_tool_use_id) {
        insertChildToolUseBlock(stream, tool.parent_tool_use_id, tool, tool.task_index, tool.task_description);
      } else {
        stream.toolOutputAccumulated = '';
        stream.accumulatedText = '';
        stream.accumulatedReasoning = '';
        if (!stream.toolUsesArray.some(t => t.id === tool.id)) {
          stream.toolUsesArray = [...stream.toolUsesArray, tool];
        }
        insertToolUseBlock(stream, tool);
      }
      emit(stream, 'snapshot-updated');
    },
    onToolUsePending: (pending) => {
      markActive();
      insertPendingToolUseBlock(stream, pending);
      emit(stream, 'snapshot-updated');
    },
    onToolResult: (res) => {
      markActive();
      if (res.parent_tool_use_id) {
        insertChildToolResultBlock(stream, res.parent_tool_use_id, res, res.task_index);
      } else {
        stream.toolOutputAccumulated = '';
        const existingIdx = stream.toolResultsArray.findIndex(r => r.tool_use_id === res.tool_use_id);
        if (existingIdx >= 0) {
          const next = [...stream.toolResultsArray];
          next[existingIdx] = res;
          stream.toolResultsArray = next;
        } else {
          stream.toolResultsArray = [...stream.toolResultsArray, res];
        }
        insertToolResultBlock(stream, res);
      }
      emit(stream, 'snapshot-updated');
    },
    onSubagentDone: (info) => {
      markActive();
      // 子代理明确完成：关闭其 streaming block + 打 marker，避免「中间空窗期」误判状态
      const status: 'completed' | 'failed' = info.is_error ? 'failed' : 'completed';
      markChildTaskDone(stream, info.parent_tool_use_id, info.task_index, status, info.task_description);
      emit(stream, 'snapshot-updated');
    },
    onToolOutput: (data) => {
      markActive();
      const next = stream.toolOutputAccumulated + (stream.toolOutputAccumulated ? '\n' : '') + data;
      stream.toolOutputAccumulated = next.length > 5000 ? next.slice(-5000) : next;
      emit(stream, 'snapshot-updated');
    },
    onCompact: (data) => {
      markActive();
      updateOrCreateCompactBlock(stream, data.phase, data.text, data.summary);
      const lastBlock = stream.streamingBlocksArray[stream.streamingBlocksArray.length - 1];
      if (lastBlock?.type === 'compact') {
        stream.snapshot = {
          ...stream.snapshot,
          statusText: lastBlock.isStreaming
            ? `Compressing context...`
            : (lastBlock.compactSummary ? `Context compressed` : undefined),
        };
      }
      emit(stream, 'snapshot-updated');
    },
    onToolProgress: (toolName, elapsed) => {
      markActive();
      stream.snapshot = { ...stream.snapshot, statusText: `Running ${toolName}... (${elapsed}s)` };
      emit(stream, 'snapshot-updated');
    },
    onStatus: (text) => {
      markActive();
      if (text?.startsWith('Connected (')) {
        stream.snapshot = { ...stream.snapshot, statusText: text };
        emit(stream, 'snapshot-updated');
        setTimeout(() => {
          if (stream.snapshot.statusText === text) {
            stream.snapshot = { ...stream.snapshot, statusText: undefined };
            emit(stream, 'snapshot-updated');
          }
        }, 2000);
      } else {
        stream.snapshot = { ...stream.snapshot, statusText: text };
        emit(stream, 'snapshot-updated');
      }
    },
    onWarning: (message) => {
      markActive();
      stream.streamingBlocksArray = [
        ...stream.streamingBlocksArray,
        {
          type: 'warning',
          id: `warning-${Date.now()}`,
          content: message,
        },
      ];
      emit(stream, 'snapshot-updated');
    },
    onRetry: (message) => {
      markActive();
      handleRetry(stream, message);
      emit(stream, 'snapshot-updated');
    },
    onPermissionRequest: (permData) => {
      markActive();
      stream.snapshot = {
        ...stream.snapshot,
        pendingPermission: permData,
        permissionResolved: null,
      };
      emit(stream, 'permission-request');
    },
    onUserQuestion: (questionData) => {
      markActive();
      stream.snapshot = {
        ...stream.snapshot,
        pendingQuestions: [...(stream.snapshot.pendingQuestions || []), {
          questionId: questionData.questionId,
          question: questionData.question,
          options: normalizeUserQuestionOptions(questionData.options),
          multiSelect: questionData.multiSelect,
        }],
      };
      emit(stream, 'user-question');
    },
    onToolTimeout: (toolName, elapsedSeconds) => {
      markActive();
      stream.toolTimeoutInfo = { toolName, elapsedSeconds };
    },
    onModeChanged: (sdkMode) => {
      markActive();
      if (params.onModeChanged) {
        params.onModeChanged(sdkMode);
      }
    },
    onTaskUpdate: (sessionId, todos) => {
      markActive();
      window.dispatchEvent(new CustomEvent('tasks-updated', { detail: { sessionId, todos } }));
    },
    onKeepAlive: () => {
      markActive();
    },
    onError: (acc) => {
      markActive();
      clearRetryBannerIfAny(stream);
      stream.accumulatedText = acc;
      updateOrAppendTextBlock(stream, 'text', acc);
      emit(stream, 'snapshot-updated');
    },
    onInitMeta: (meta) => {
      markActive();
      params.onInitMeta?.(meta);
    },
    onSkillsUpdated: (data) => {
      markActive();
      params.onSkillsUpdated?.(data);
    },
    onMemoryChanged: (data) => {
      markActive();
      showToast({ type: 'info', message: `${data.title} ${data.message}`, duration: 4000 });
    },
    onResult: (usage) => {
      markActive();
      clearRetryBannerIfAny(stream);
      applyUsage(stream, usage ?? null);
    },
    onUsage: (usage) => {
      markActive();
      applyUsage(stream, usage);
    },
    onStopped: () => {
      markActive();
      if (stream.isRetrying) {
        clearRetryBannerIfAny(stream);
        emit(stream, 'snapshot-updated');
      }
      deps.onStop?.();
    },
    onSnapshot: (snapshot: SessionStreamSnapshot) => {
      markActive();
      // Full state restore from the server. This fires on every (re)subscribe
      // — for the initial subscribe the snapshot is essentially empty (no
      // content yet), and for reconnect it carries the entire accumulated
      // state. We rebuild the stream fields from the snapshot so subsequent
      // live events append to the correct baseline.
      stream.accumulatedText = snapshot.streamingContent || '';
      stream.accumulatedReasoning = snapshot.streamingReasoning || '';
      stream.streamingBlocksArray = [...(snapshot.streamingBlocks || [])];
      stream.toolUsesArray = [...(snapshot.toolUses || [])];
      stream.toolResultsArray = [...(snapshot.toolResults || [])];
      stream.toolOutputAccumulated = snapshot.streamingToolOutput || '';
      stream.snapshot = { ...snapshot };
      emit(stream, 'snapshot-updated');
    },
  };
}
