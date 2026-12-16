import type { InboundMessage, OutboundMessage, StreamingPreviewState } from '../types';
import type { BaseChannelAdapter } from '../channel-adapter';
import { deliver } from '../delivery-layer';
import * as router from '../channel-router';
import * as engine from '../conversation-engine';
import * as broker from '../permission-broker';
import { insertAuditLog, updateChannelBinding } from '../../db';
import { escapeHtml } from '../adapters/telegram-utils';
import { sanitizeInput, validateWorkingDirectory } from '../security/validators';
import { deliverResponse, flushPreview, getStreamConfig, generateDraftId } from './deliver-response';
import { handleCommand } from './handle-command';

export async function handleMessage(
  adapter: BaseChannelAdapter,
  msg: InboundMessage,
): Promise<void> {
  const adapterState = getState();
  const meta = adapterState.adapterMeta.get(adapter.channelType) || { lastMessageAt: null, lastError: null };
  meta.lastMessageAt = new Date().toISOString();
  adapterState.adapterMeta.set(adapter.channelType, meta);

  const ack = () => {
    if (msg.updateId != null && adapter.acknowledgeUpdate) {
      adapter.acknowledgeUpdate(msg.updateId);
    }
  };

  if (msg.callbackData) {
    if (msg.callbackData.startsWith('cwd:')) {
      const targetDir = msg.callbackData.slice(4);
      const validated = validateWorkingDirectory(targetDir);
      if (validated) {
        const binding = router.resolve(msg.address);
        router.updateBinding(binding.id, { workingDirectory: validated, sdkSessionId: '' });
        await deliver(adapter, {
          address: msg.address,
          text: `Working directory switched to <code>${escapeHtml(validated)}</code>\n(Next message starts fresh context)`,
          parseMode: 'HTML',
          replyToMessageId: msg.messageId,
        });
      }
      ack();
      return;
    }

    const handled = broker.handlePermissionCallback(msg.callbackData, msg.address.chatId, msg.callbackMessageId);
    if (handled) {
      const confirmMsg: OutboundMessage = {
        address: msg.address,
        text: broker.permissionReceipt(handled),
        parseMode: 'plain',
        replyToMessageId: msg.messageId,
      };
      await deliver(adapter, confirmMsg);
    }
    ack();
    return;
  }

  const rawText = msg.text.trim();
  const hasAttachments = msg.attachments && msg.attachments.length > 0;
  if (!rawText && !hasAttachments) { ack(); return; }

  if (rawText.startsWith('/')) {
    await handleCommand(adapter, msg, rawText, msg.messageId);
    ack();
    return;
  }

  const { text, truncated } = sanitizeInput(rawText);
  if (truncated) {
    console.warn(`[bridge-manager] Input truncated from ${rawText.length} to ${text.length} chars for chat ${msg.address.chatId}`);
    insertAuditLog({
      channelType: adapter.channelType,
      chatId: msg.address.chatId,
      direction: 'inbound',
      messageId: msg.messageId,
      summary: `[TRUNCATED] Input truncated from ${rawText.length} chars`,
    });
  }

  if (!text && !hasAttachments) { ack(); return; }

  const binding = router.resolve(msg.address);

  adapter.onMessageStart?.(msg.address.chatId);

  const taskAbort = new AbortController();
  const state = getState();
  state.activeTasks.set(binding.zeroneSessionId, taskAbort);

  let previewState: StreamingPreviewState | null = null;
  const caps = adapter.getPreviewCapabilities?.(msg.address.chatId) ?? null;
  if (caps?.supported) {
    previewState = {
      draftId: generateDraftId(),
      chatId: msg.address.chatId,
      lastSentText: '',
      lastSentAt: 0,
      degraded: false,
      throttleTimer: null,
      pendingText: '',
    };
  }

  let cardController: import('../../channels/types').CardStreamController | null = null;
  let cardMessageId: string | null = null;
  let cardCreating = false;
  let cardBufferedText = '';
  let cardFinalized = false;
  let cardCreatePromise: Promise<void> | null = null;
  const cardToolCalls: import('../../channels/types').ToolCallInfo[] = [];

  if (!previewState && adapter.getCardStreamController) {
    cardController = adapter.getCardStreamController();
    console.log('[bridge-manager] Card stream controller:', cardController ? 'available' : 'null');
  }

  const streamCfg = previewState ? getStreamConfig(adapter.channelType) : null;

  let onPartialText: ((fullText: string) => void) | undefined;

  if (previewState && streamCfg) {
    const ps = previewState;
    const cfg = streamCfg;
    onPartialText = (fullText: string) => {
      if (ps.degraded) return;

      ps.pendingText = fullText.length > cfg.maxChars
        ? fullText.slice(0, cfg.maxChars) + '...'
        : fullText;

      const delta = ps.pendingText.length - ps.lastSentText.length;
      const elapsed = Date.now() - ps.lastSentAt;

      if (delta < cfg.minDeltaChars && ps.lastSentAt > 0) {
        if (!ps.throttleTimer) {
          ps.throttleTimer = setTimeout(() => {
            ps.throttleTimer = null;
            if (!ps.degraded) flushPreview(adapter, ps, cfg);
          }, cfg.intervalMs);
        }
        return;
      }

      if (elapsed < cfg.intervalMs && ps.lastSentAt > 0) {
        if (!ps.throttleTimer) {
          ps.throttleTimer = setTimeout(() => {
            ps.throttleTimer = null;
            if (!ps.degraded) flushPreview(adapter, ps, cfg);
          }, cfg.intervalMs - elapsed);
        }
        return;
      }

      if (ps.throttleTimer) {
        clearTimeout(ps.throttleTimer);
        ps.throttleTimer = null;
      }
      flushPreview(adapter, ps, cfg);
    };
  } else if (cardController) {
    onPartialText = (fullText: string) => {
      if (cardCreating) {
        cardBufferedText = fullText;
        return;
      }

      if (!cardMessageId) {
        cardCreating = true;
        cardBufferedText = fullText;
        cardCreatePromise = cardController!.create(msg.address.chatId, fullText, msg.messageId).then((msgId) => {
          cardCreating = false;
          cardMessageId = msgId || null;
          if (cardMessageId && cardBufferedText && cardBufferedText !== fullText) {
            cardController!.update(cardMessageId, cardBufferedText).catch(() => {});
          }
        }).catch(() => {
          cardCreating = false;
        });
        return;
      }

      cardController!.update(cardMessageId, fullText).catch(() => {});
    };
  }

  let onToolEvent: ((event: { type: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean }) => void) | undefined;
  if (cardController) {
    onToolEvent = (event) => {
      if (event.type === 'tool_use') {
        cardToolCalls.push({ id: event.id!, name: event.name!, status: 'running' });
      } else if (event.type === 'tool_result') {
        const tc = cardToolCalls.find((t) => t.id === event.tool_use_id);
        if (tc) tc.status = event.is_error ? 'error' : 'complete';
      }

      if (!cardMessageId && !cardCreating) {
        cardCreating = true;
        cardCreatePromise = cardController!.create(msg.address.chatId, '', msg.messageId).then((msgId) => {
          cardCreating = false;
          cardMessageId = msgId || null;
          if (cardMessageId && cardController?.updateToolCalls) {
            cardController.updateToolCalls(cardMessageId, cardToolCalls);
          }
          if (cardMessageId && cardBufferedText) {
            cardController!.update(cardMessageId, cardBufferedText).catch(() => {});
          }
        }).catch(() => { cardCreating = false; });
        return;
      }

      if (cardMessageId && cardController?.updateToolCalls) {
        cardController.updateToolCalls(cardMessageId, cardToolCalls);
      }
    };
  }

  try {
    const promptText = text || (hasAttachments ? 'Describe this image.' : '');

    const result = await engine.processMessage({
      binding,
      text: promptText,
      callbacks: {
        onPermissionRequest: async (perm) => {
          await broker.forwardPermissionRequest({
            adapter,
            address: msg.address,
            permissionRequestId: perm.permissionRequestId,
            toolName: perm.toolName,
            toolInput: perm.toolInput,
            sessionId: binding.zeroneSessionId,
            suggestions: perm.suggestions,
            replyToMessageId: msg.messageId,
          });
        },
        onPartialText,
        onToolEvent,
      },
      abortSignal: taskAbort.signal,
      files: hasAttachments ? msg.attachments : undefined,
    });

    if (cardCreatePromise) {
      await cardCreatePromise;
    }

    if (result.responseText) {
      if (cardController && cardMessageId) {
        const finalStatus = result.hasError ? 'error' : 'completed';
        await cardController.finalize(cardMessageId, result.responseText, finalStatus);
        cardFinalized = true;
      } else {
        await deliverResponse(adapter, msg.address, result.responseText, binding.zeroneSessionId, msg.messageId);
      }
    } else if (result.hasError) {
      if (cardController && cardMessageId) {
        await cardController.finalize(cardMessageId, `❌ Error: ${result.errorMessage}`, 'error');
        cardFinalized = true;
      } else {
        const errorResponse: OutboundMessage = {
          address: msg.address,
          text: `<b>Error:</b> ${escapeHtml(result.errorMessage)}`,
          parseMode: 'HTML',
          replyToMessageId: msg.messageId,
        };
        await deliver(adapter, errorResponse);
      }
    }

    if (binding.id) {
      try {
        if (result.hasError) {
          updateChannelBinding(binding.id, { sdkSessionId: '' });
        } else if (result.sdkSessionId) {
          updateChannelBinding(binding.id, { sdkSessionId: result.sdkSessionId });
        }
      } catch { /* best effort */ }
    }
  } finally {
    if (previewState) {
      if (previewState.throttleTimer) {
        clearTimeout(previewState.throttleTimer);
        previewState.throttleTimer = null;
      }
      adapter.endPreview?.(msg.address.chatId, previewState.draftId);
    }

    if (cardController && !cardFinalized) {
      const pending = cardCreatePromise as Promise<void> | null;
      if (pending) await pending.catch(() => {});
      if (cardMessageId) {
        cardController.finalize(cardMessageId, '⚠️ Response interrupted.', 'interrupted').catch(() => {});
      }
    }

    state.activeTasks.delete(binding.zeroneSessionId);
    adapter.onMessageEnd?.(msg.address.chatId);
    ack();
  }
}

export interface AdapterMeta {
  lastMessageAt: string | null;
  lastError: string | null;
}

export interface BridgeManagerState {
  adapters: Map<string, BaseChannelAdapter>;
  adapterMeta: Map<string, AdapterMeta>;
  running: boolean;
  startedAt: string | null;
  loopAborts: Map<string, AbortController>;
  activeTasks: Map<string, AbortController>;
  sessionLocks: Map<string, Promise<void>>;
  autoStartChecked: boolean;
}

const GLOBAL_KEY = '__bridge_manager__';

export function getState(): BridgeManagerState {
  const g = globalThis as unknown as Record<string, BridgeManagerState>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = {
      adapters: new Map(),
      adapterMeta: new Map(),
      running: false,
      startedAt: null,
      loopAborts: new Map(),
      activeTasks: new Map(),
      sessionLocks: new Map(),
      autoStartChecked: false,
    };
  }
  if (!g[GLOBAL_KEY].sessionLocks) {
    g[GLOBAL_KEY].sessionLocks = new Map();
  }
  return g[GLOBAL_KEY];
}
