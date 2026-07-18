import type { InboundMessage, OutboundMessage } from '../types';
import type { BaseChannelAdapter } from '../channel-adapter';
import { deliver } from '../delivery-layer';
import * as router from '../channel-router';
import * as broker from '../permission-broker';
import { insertAuditLog } from '../../db';
import { escapeHtml } from '../adapters/telegram-utils';
import {
  validateWorkingDirectory,
  validateSessionId,
  isDangerousInput,
  validateMode,
} from '../security/validators';
import { ChannelPluginAdapter } from '../../channels/channel-plugin-adapter';
import { getState } from './handle-message';

function extractRealChatId(chatId: string): string {
  const threadIdx = chatId.indexOf(':thread:');
  return threadIdx >= 0 ? chatId.slice(0, threadIdx) : chatId;
}

export async function handleCommand(
  adapter: BaseChannelAdapter,
  msg: InboundMessage,
  text: string,
  replyToMessageId?: string,
): Promise<void> {
  const parts = text.split(/\s+/);
  const command = parts[0].split('@')[0].toLowerCase();
  const args = parts.slice(1).join(' ').trim();

  const dangerCheck = isDangerousInput(text);
  if (dangerCheck.dangerous) {
    insertAuditLog({
      channelType: adapter.channelType,
      chatId: msg.address.chatId,
      direction: 'inbound',
      messageId: msg.messageId,
      summary: `[BLOCKED] Dangerous input detected: ${dangerCheck.reason}`,
    });
    console.warn(`[bridge-manager] Blocked dangerous command input from chat ${msg.address.chatId}: ${dangerCheck.reason}`);
    await deliver(adapter, {
      address: msg.address,
      text: `Command rejected: invalid input detected.`,
      parseMode: 'plain',
      replyToMessageId,
    });
    return;
  }

  let response = '';

  switch (command) {
    case '/start':
      response = [
        '<b>Zerone Bridge</b>',
        '',
        'Send any message to interact with Zerone.',
        'Type /help for available commands.',
      ].join('\n');
      break;

    case '/new': {
      let workDir: string | undefined;
      if (args) {
        const validated = validateWorkingDirectory(args);
        if (!validated) {
          response = 'Invalid path. Must be an absolute path without traversal sequences.';
          break;
        }
        workDir = validated;
      } else {
        const current = router.resolve(msg.address);
        if (current.workingDirectory) {
          workDir = current.workingDirectory;
        }
      }
      const binding = router.createBinding(msg.address, workDir);
      response = `New session created.\nSession: <code>${binding.zeroneSessionId.slice(0, 8)}...</code>\nCWD: <code>${escapeHtml(binding.workingDirectory || '~')}</code>`;
      break;
    }

    case '/bind': {
      if (!args) {
        response = 'Usage: /bind &lt;session_id&gt;';
        break;
      }
      if (!validateSessionId(args)) {
        response = 'Invalid session ID format. Expected a 32-64 character hex/UUID string.';
        break;
      }
      const binding = router.bindToSession(msg.address, args);
      if (binding) {
        response = `Bound to session <code>${args.slice(0, 8)}...</code>`;
      } else {
        response = 'Session not found.';
      }
      break;
    }

    case '/cwd': {
      if (args) {
        const validatedPath = validateWorkingDirectory(args);
        if (!validatedPath) {
          response = 'Invalid path. Must be an absolute path without traversal sequences or special characters.';
          break;
        }
        const binding = router.resolve(msg.address);
        router.updateBinding(binding.id, { workingDirectory: validatedPath, sdkSessionId: '' });
        response = `Working directory set to <code>${escapeHtml(validatedPath)}</code>\n(SDK session reset — next message starts fresh context)`;
        break;
      }

      const bindings = router.listBindings(msg.address.channelType);
      const uniqueDirs = [...new Set(
        bindings
          .filter((b) => b.active)
          .map((b) => b.workingDirectory)
          .filter((d): d is string => !!d && d !== '~')
      )].slice(0, 8);

      if (uniqueDirs.length === 0) {
        response = 'No project directories found.\nUsage: /cwd /path/to/directory';
        break;
      }

      const currentBinding = router.resolve(msg.address);
      const currentCwd = currentBinding.workingDirectory || '~';

      const inlineButtons = uniqueDirs.map((dir) => {
        const label = dir === currentCwd ? `📍 ${dir.split('/').pop() || dir}` : (dir.split('/').pop() || dir);
        return [{
          text: label,
          callbackData: `cwd:${dir}`,
        }];
      });

      const cardMsg: OutboundMessage = {
        address: msg.address,
        text: `<b>Switch Working Directory</b>\n\nCurrent: <code>${escapeHtml(currentCwd)}</code>\n\nSelect a project:`,
        parseMode: 'HTML',
        replyToMessageId,
        inlineButtons,
      };
      await deliver(adapter, cardMsg);
      return;
    }

    case '/mode': {
      if (!validateMode(args)) {
        response = 'Usage: /mode plan|code|ask';
        break;
      }
      const binding = router.resolve(msg.address);
      router.updateBinding(binding.id, { mode: args });
      response = `Mode set to <b>${args}</b>`;
      break;
    }

    case '/status': {
      const binding = router.resolve(msg.address);
      response = [
        '<b>Bridge Status</b>',
        '',
        `Session: <code>${binding.zeroneSessionId.slice(0, 8)}...</code>`,
        `CWD: <code>${escapeHtml(binding.workingDirectory || '~')}</code>`,
        `Mode: <b>${binding.mode}</b>`,
        `Model: <code>${binding.model || 'default'}</code>`,
      ].join('\n');
      break;
    }

    case '/sessions': {
      const bindings = router.listBindings(adapter.channelType);
      if (bindings.length === 0) {
        response = 'No sessions found.';
      } else {
        const lines = ['<b>Sessions:</b>', ''];
        for (const b of bindings.slice(0, 10)) {
          const active = b.active ? 'active' : 'inactive';
          lines.push(`<code>${b.zeroneSessionId.slice(0, 8)}...</code> [${active}] ${escapeHtml(b.workingDirectory || '~')}`);
        }
        response = lines.join('\n');
      }
      break;
    }

    case '/stop': {
      const binding = router.resolve(msg.address);
      const st = getState();
      const taskAbort = st.activeTasks.get(binding.zeroneSessionId);
      if (taskAbort) {
        taskAbort.abort();
        st.activeTasks.delete(binding.zeroneSessionId);
        response = 'Stopping current task...';
      } else {
        response = 'No task is currently running.';
      }
      break;
    }

    case '/perm': {
      const permParts = args.split(/\s+/);
      const permAction = permParts[0];
      const permId = permParts.slice(1).join(' ');
      if (!permAction || !permId || !['allow', 'allow_session', 'deny'].includes(permAction)) {
        response = 'Usage: /perm allow|allow_session|deny &lt;permission_id&gt;';
        break;
      }
      const callbackData = `perm:${permAction}:${permId}`;
      const handled = broker.handlePermissionCallback(callbackData, msg.address.chatId);
      if (handled) {
        response = `Permission ${permAction}: recorded.`;
      } else {
        response = `Permission not found or already resolved.`;
      }
      break;
    }

    case '/history': {
      if (!(adapter instanceof ChannelPluginAdapter)) {
        response = 'History is not supported for this channel type.';
        break;
      }
      const plugin = adapter.getPlugin();
      if (!plugin.getCardStreamController && !plugin.meta?.channelType) {
        response = 'History is not available.';
        break;
      }
      try {
        const { readMessages, readThreadMessages } = await import('../../channels/feishu/message-actions');
        const restClient = (plugin as unknown as { gateway?: { getRestClient(): import('@larksuiteoapi/node-sdk').Client | null } }).gateway?.getRestClient();
        if (!restClient) {
          response = 'Channel not connected.';
          break;
        }
        const pageSize = parseInt(args, 10) || 10;
        const chatIdRaw = msg.address.chatId;
        const threadIdx = chatIdRaw.indexOf(':thread:');

        let result;
        if (threadIdx >= 0) {
          const threadId = chatIdRaw.slice(threadIdx + ':thread:'.length);
          result = await readThreadMessages(restClient, threadId, { pageSize });
        } else {
          const realChatId = extractRealChatId(chatIdRaw);
          result = await readMessages(restClient, realChatId, { pageSize });
        }

        if (result.items.length === 0) {
          response = 'No messages found.';
        } else {
          const lines = [`<b>Recent ${result.items.length} messages:</b>`, ''];
          for (const item of result.items) {
            const time = item.createTime ? new Date(parseInt(item.createTime, 10) * 1000).toLocaleString() : '?';
            let content = '';
            try {
              const parsed = JSON.parse(item.content);
              content = (parsed.text ?? '').slice(0, 80);
            } catch {
              content = item.content.slice(0, 80);
            }
            lines.push(`[${time}] ${escapeHtml(content)}`);
          }
          if (result.hasMore) lines.push('\n<i>(more messages available)</i>');
          response = lines.join('\n');
        }
      } catch (err) {
        response = `Failed to fetch history: ${err instanceof Error ? escapeHtml(err.message) : 'unknown error'}`;
      }
      break;
    }

    case '/search': {
      if (!args) {
        response = 'Usage: /search &lt;keyword&gt;';
        break;
      }
      if (!(adapter instanceof ChannelPluginAdapter)) {
        response = 'Search is not supported for this channel type.';
        break;
      }
      try {
        const { searchMessages } = await import('../../channels/feishu/message-actions');
        const plugin = adapter.getPlugin();
        const restClient = (plugin as unknown as { gateway?: { getRestClient(): import('@larksuiteoapi/node-sdk').Client | null } }).gateway?.getRestClient();
        if (!restClient) {
          response = 'Channel not connected.';
          break;
        }
        const realChatId = extractRealChatId(msg.address.chatId);
        const result = await searchMessages(restClient, realChatId, args, { pageSize: 10 });
        if (result.items.length === 0) {
          response = `No messages matching "<b>${escapeHtml(args)}</b>".`;
        } else {
          const lines = [`<b>${result.items.length} result(s) for "${escapeHtml(args)}":</b>`, ''];
          for (const item of result.items) {
            const time = item.createTime ? new Date(parseInt(item.createTime, 10) * 1000).toLocaleString() : '?';
            let content = '';
            try {
              const parsed = JSON.parse(item.content);
              content = (parsed.text ?? '').slice(0, 100);
            } catch {
              content = item.content.slice(0, 100);
            }
            lines.push(`[${time}] ${escapeHtml(content)}`);
          }
          response = lines.join('\n');
        }
      } catch (err) {
        response = `Search failed: ${err instanceof Error ? escapeHtml(err.message) : 'unknown error'}`;
      }
      break;
    }

    case '/feishu': {
      const subArgs = args.split(/\s+/);
      const subcommand = subArgs[0]?.toLowerCase() || 'help';

      switch (subcommand) {
        case 'start': {
          if (!(adapter instanceof ChannelPluginAdapter)) {
            response = 'This command is only available in Feishu channels.';
            break;
          }
          const plugin = adapter.getPlugin();
          const config = (plugin as unknown as { getConfig?(): Record<string, unknown> | null }).getConfig?.() as Record<string, unknown> | null;
          if (!config) {
            response = '❌ Feishu plugin not configured.\n\nPlease set App ID and App secret in Zerone settings, or use /feishu auth.';
            break;
          }
          const validationError = plugin.validateConfig();
          if (validationError) {
            response = `❌ Configuration error: ${validationError}`;
            break;
          }
          const capabilities = plugin.getCapabilities();
          const lines = [
            '✅ Feishu Bridge is running',
            '',
            `Streaming: ${capabilities.streaming ? '✅ Enabled' : '❌ Disabled'}`,
            `Thread Reply: ${capabilities.threadReply ? '✅' : '❌'}`,
            `Search: ${capabilities.search ? '✅' : '❌'}`,
            `History: ${capabilities.history ? '✅' : '❌'}`,
          ];
          response = lines.join('\n');
          break;
        }

        case 'auth': {
          if (!(adapter instanceof ChannelPluginAdapter)) {
            response = 'This command is only available in Feishu channels.';
            break;
          }
          const plugin = adapter.getPlugin();
          const config = (plugin as unknown as { getConfig?(): Record<string, unknown> | null }).getConfig?.() as Record<string, unknown> | null;
          if (!config) {
            response = '❌ App credentials not configured.\n\nPlease configure App ID and App Secret in Zerone Settings → Bridge → Feishu.';
            break;
          }
          response = [
            '🔐 Feishu Auth Status',
            '',
            `App ID: ${config.appId as string}`,
            `DM Policy: ${config.dmPolicy as string}`,
            `Allow From: ${((config.allowFrom as string[] | undefined) || []).join(', ') || '(all)'}`,
            '',
            'ℹ️ Zerone uses app-level bot tokens.',
            'User-level OAuth (user_access_token) is not yet supported.',
            'Some features requiring user identity (cross-chat search, sending as user) are unavailable.',
          ].join('\n');
          break;
        }

        case 'doctor': {
          if (!(adapter instanceof ChannelPluginAdapter)) {
            response = 'This command is only available in Feishu channels.';
            break;
          }
          const plugin = adapter.getPlugin();
          const config = (plugin as unknown as { getConfig?(): Record<string, unknown> | null }).getConfig?.() as Record<string, unknown> | null;
          const lines = ['🔍 Feishu Doctor', ''];

          if (!config) {
            lines.push('❌ Configuration: Not configured');
          } else {
            lines.push('✅ Configuration: OK');
            lines.push(`   App ID: ${config.appId as string}`);
            lines.push(`   DM Policy: ${config.dmPolicy as string}`);
            lines.push(`   Thread Session: ${config.threadSession ? 'Yes' : 'No'}`);
            lines.push(`   Streaming: Enabled`);
          }

          if (plugin.isRunning()) {
            lines.push('✅ Connection: WebSocket connected');
          } else {
            lines.push('❌ Connection: Not running');
          }

          const caps = plugin.getCapabilities();
          lines.push('');
          lines.push('Capabilities:');
          lines.push(`   Streaming Cards: ${caps.streaming ? '✅' : '❌'}`);
          lines.push(`   Thread Reply: ${caps.threadReply ? '✅' : '❌'}`);
          lines.push(`   Message Search: ${caps.search ? '✅' : '❌ (requires user_access_token)'}`);
          lines.push(`   Message History: ${caps.history ? '✅' : '❌'}`);

          lines.push('');
          lines.push('Known Limitations (Zerone vs OpenClaw):');
          lines.push('   • No user_access_token / OAuth Device Flow');
          lines.push('   • No cross-chat search (search.message.create requires UAT)');
          lines.push('   • No "send as user" capability');
          lines.push('   • Simplified card streaming (no reasoning phase display)');

          response = lines.join('\n');
          break;
        }

        default: {
          response = [
            'Feishu Bridge Commands',
            '',
            '/feishu start — Check plugin status and configuration',
            '/feishu auth — View auth status and guidance',
            '/feishu doctor — Run diagnostics',
            '/feishu help — Show this help',
          ].join('\n');
          break;
        }
      }
      break;
    }

    case '/help':
      response = [
        '<b>Zerone Bridge Commands</b>',
        '',
        '<b>Session:</b>',
        '/new [path] - Create new session (optional: specify CWD)',
        '/cwd /path - Change CWD, reset context',
        '/bind &lt;session_id&gt; - Bind to existing session',
        '/mode plan|code|ask - Change mode',
        '/status - Show session / CWD / mode / model',
        '/sessions - List recent sessions',
        '/stop - Stop current task',
        '',
        '<b>Messages:</b>',
        '/history [count] - Show recent messages',
        '/search &lt;keyword&gt; - Search in current chat',
        '/perm allow|deny &lt;id&gt; - Permission response',
        '',
        '<b>Feishu:</b>',
        '/feishu doctor - Run diagnostics',
        '/feishu auth - View auth status',
      ].join('\n');
      break;

    default:
      response = `Unknown command: ${escapeHtml(command)}\nType /help for available commands.`;
  }

  if (response) {
    await deliver(adapter, {
      address: msg.address,
      text: response,
      parseMode: 'HTML',
      replyToMessageId,
    });
  }
}
