import type { ChannelAddress, SendResult, StreamingPreviewState } from '../types';
import type { BaseChannelAdapter } from '../channel-adapter';
import { deliver, deliverRendered, chunkText } from '../delivery-layer';
import { PLATFORM_LIMITS as limits } from '../types';
import { markdownToTelegramChunks } from '../markdown/telegram';
import { markdownToDiscordChunks } from '../markdown/discord';
import { getSetting } from '../../db';

export interface StreamConfig {
  intervalMs: number;
  minDeltaChars: number;
  maxChars: number;
}

const STREAM_DEFAULTS: Record<string, StreamConfig> = {
  telegram: { intervalMs: 700, minDeltaChars: 20, maxChars: 3900 },
  discord: { intervalMs: 1500, minDeltaChars: 40, maxChars: 1900 },
};

export function getStreamConfig(channelType = 'telegram'): StreamConfig {
  const defaults = STREAM_DEFAULTS[channelType] || STREAM_DEFAULTS.telegram;
  const prefix = `bridge_${channelType}_stream_`;
  const intervalMs = parseInt(getSetting(`${prefix}interval_ms`) || '', 10) || defaults.intervalMs;
  const minDeltaChars = parseInt(getSetting(`${prefix}min_delta_chars`) || '', 10) || defaults.minDeltaChars;
  const maxChars = parseInt(getSetting(`${prefix}max_chars`) || '', 10) || defaults.maxChars;
  return { intervalMs, minDeltaChars, maxChars };
}

export function generateDraftId(): number {
  return (Math.floor(Math.random() * 0x7FFFFFFE) + 1);
}

export function flushPreview(
  adapter: BaseChannelAdapter,
  state: StreamingPreviewState,
  config: StreamConfig,
): void {
  if (state.degraded || !adapter.sendPreview) return;

  const text = state.pendingText.length > config.maxChars
    ? state.pendingText.slice(0, config.maxChars) + '...'
    : state.pendingText;

  state.lastSentText = text;
  state.lastSentAt = Date.now();

  adapter.sendPreview(state.chatId, text, state.draftId).then(result => {
    if (result === 'degrade') state.degraded = true;
  }).catch(() => {});
}

export async function deliverResponse(
  adapter: BaseChannelAdapter,
  address: ChannelAddress,
  responseText: string,
  sessionId: string,
  replyToMessageId?: string,
): Promise<SendResult> {
  if (adapter.channelType === 'telegram') {
    const chunks = markdownToTelegramChunks(responseText, 4096);
    if (chunks.length > 0) {
      return deliverRendered(adapter, address, chunks, { sessionId, replyToMessageId });
    }
    return { ok: true };
  }
  if (adapter.channelType === 'discord') {
    const chunks = markdownToDiscordChunks(responseText, 2000);
    for (let i = 0; i < chunks.length; i++) {
      const result = await deliver(adapter, {
        address,
        text: chunks[i].text,
        parseMode: 'Markdown',
        replyToMessageId,
      }, { sessionId });
      if (!result.ok) return result;
    }
    return { ok: true };
  }
  if (adapter.channelType === 'feishu') {
    return deliver(adapter, {
      address,
      text: responseText,
      parseMode: 'Markdown',
      replyToMessageId,
    }, { sessionId });
  }
  if (adapter.channelType === 'qq') {
    const QQ_MAX_CHUNKS = 3;
    const limit = limits.qq || 2000;
    const fullText = responseText;
    const chunks = chunkText(fullText, limit);

    const effectiveChunks = chunks.length > QQ_MAX_CHUNKS
      ? [...chunks.slice(0, QQ_MAX_CHUNKS - 1), chunks.slice(QQ_MAX_CHUNKS - 1).join('\n').slice(0, limit - 30) + '\n\n[... response truncated]']
      : chunks;

    for (let i = 0; i < effectiveChunks.length; i++) {
      const result = await deliver(adapter, {
        address,
        text: effectiveChunks[i],
        parseMode: 'plain',
        replyToMessageId,
      }, { sessionId });
      if (!result.ok) return result;
    }
    return { ok: true };
  }
  if (adapter.channelType === 'weixin') {
    const WEIXIN_MAX_CHUNKS = 5;
    const limit = limits.weixin || 4096;
    const chunks = chunkText(responseText, limit);

    const effectiveChunks = chunks.length > WEIXIN_MAX_CHUNKS
      ? [...chunks.slice(0, WEIXIN_MAX_CHUNKS - 1), chunks.slice(WEIXIN_MAX_CHUNKS - 1).join('\n').slice(0, limit - 30) + '\n\n[... response truncated]']
      : chunks;

    for (let i = 0; i < effectiveChunks.length; i++) {
      const result = await deliver(adapter, {
        address,
        text: effectiveChunks[i],
        parseMode: 'plain',
        replyToMessageId,
      }, { sessionId });
      if (!result.ok) return result;
    }
    return { ok: true };
  }

  return deliver(adapter, {
    address,
    text: responseText,
    parseMode: 'plain',
    replyToMessageId,
  }, { sessionId });
}
