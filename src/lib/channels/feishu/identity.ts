/**
 * Feishu bot identity resolution.
 */

import type * as lark from '@larksuiteoapi/node-sdk';
import type { FeishuBotInfo } from './types';

type BotInfoClient = {
  bot: {
    v3: {
      botInfo: {
        list(): Promise<{
          data?: {
            bot?: { app_id?: string; app_name?: string; open_id?: string };
          };
        }>;
      };
    };
  };
};

const LOG_TAG = '[feishu/identity]';

export async function getBotInfo(client: lark.Client): Promise<FeishuBotInfo | null> {
  try {
    const resp = await (client as unknown as BotInfoClient).bot.v3.botInfo.list();
    const bot = resp?.data?.bot;
    if (!bot) return null;
    return {
      appId: bot.app_id || '',
      botName: bot.app_name || '',
      openId: bot.open_id || '',
    };
  } catch (err) {
    console.error(LOG_TAG, 'Failed to get bot info:', err);
    return null;
  }
}
