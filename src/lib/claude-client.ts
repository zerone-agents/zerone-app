import { createAgent } from '@codeany/open-agent-sdk';
import type {
  Agent,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKPartialMessage,
  AgentOptions,
  McpStdioConfig,
  McpSseConfig,
  McpHttpConfig,
  McpServerConfig,
  ContentBlockParam,
} from '@codeany/open-agent-sdk';
import type { ClaudeStreamOptions, SSEEvent, TokenUsage, MCPServerConfig, PermissionRequestEvent, FileAttachment } from '@/types';
import { isImageFile } from '@/types';
import { registerPendingPermission } from './permission-registry';
import { registerConversation, unregisterConversation, wasSessionInterrupted, clearSessionInterrupted } from './conversation-registry';
import { setCachedPlugins } from './agent-sdk-capabilities';
import { getSetting, updateSdkSessionId, createPermissionRequest } from './db';
import { resolveForClaudeCode, toClaudeCodeEnv } from './provider-resolver';
import { findGitBash, getExpandedPath } from './platform';
import { notifyPermissionRequest, notifyGeneric } from './telegram-bot';
import { classifyError, formatClassifiedError } from './error-classifier';
import { resolveWorkingDirectory } from './working-directory';
import os from 'os';
import fs from 'fs';
import path from 'path';

/**
 * Sanitize a string for use as an environment variable value.
 * Removes null bytes and control characters that cause spawn EINVAL.
 */
function sanitizeEnvValue(value: string): string {

  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

/**
 * Sanitize all values in an env record so child_process.spawn won't
 * throw EINVAL due to invalid characters or non-string values.
 * On Windows, spawn is strict: every env value MUST be a string.
 * Spreading process.env can include undefined values which cause EINVAL.
 */
function sanitizeEnv(env: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') {
      clean[key] = sanitizeEnvValue(value);
    }
  }
  return clean;
}

/**
 * No-op: open-agent-sdk is in-process and does not use a CLI binary.
 * Preserved for call-site compatibility (used by api/claude-status/invalidate/route.ts).
 */
export function invalidateClaudeClientCache(): void {
  // No-op: no CLI path cache to invalidate
}

/**
 * Convert our MCPServerConfig to the SDK's McpServerConfig format.
 * Supports stdio, sse, and http transport types.
 */
function toSdkMcpConfig(
  servers: Record<string, MCPServerConfig>
): Record<string, McpServerConfig> {
  const result: Record<string, McpServerConfig> = {};
  for (const [name, config] of Object.entries(servers)) {
    const transport = config.type || 'stdio';

    switch (transport) {
      case 'sse': {
        if (!config.url) {
          console.warn(`[mcp] SSE server "${name}" is missing url, skipping`);
          continue;
        }
        const sseConfig: McpSseConfig = {
          type: 'sse',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          sseConfig.headers = config.headers;
        }
        result[name] = sseConfig;
        break;
      }

      case 'http': {
        if (!config.url) {
          console.warn(`[mcp] HTTP server "${name}" is missing url, skipping`);
          continue;
        }
        const httpConfig: McpHttpConfig = {
          type: 'http',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          httpConfig.headers = config.headers;
        }
        result[name] = httpConfig;
        break;
      }

      case 'stdio':
      default: {
        if (!config.command) {
          console.warn(`[mcp] stdio server "${name}" is missing command, skipping`);
          continue;
        }
        const stdioConfig: McpStdioConfig = {
          command: config.command,
          args: config.args,
          env: config.env,
        };
        result[name] = stdioConfig;
        break;
      }
    }
  }
  return result;
}

/**
 * Format an SSE line from an event object
 */
function formatSSE(event: SSEEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/**
 * Extract token usage from an SDK result message
 */
function extractTokenUsage(msg: SDKResultMessage): TokenUsage | null {
  if (!msg.usage) return null;
  return {
    input_tokens: msg.usage.input_tokens,
    output_tokens: msg.usage.output_tokens,
    cache_read_input_tokens: msg.usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: msg.usage.cache_creation_input_tokens ?? 0,
    cost_usd: 'total_cost_usd' in msg ? msg.total_cost_usd : undefined,
  };
}

/**
 * Stream Claude responses using the Agent SDK.
 * Returns a ReadableStream of SSE-formatted strings.
 */
/**
 * Get file paths for non-image attachments. If the file already has a
 * persisted filePath (written by the uploads route), reuse it. Otherwise
 * fall back to writing the file to .yione-uploads/.
 */
function getUploadedFilePaths(files: FileAttachment[], workDir: string): string[] {
  const paths: string[] = [];
  let uploadDir: string | undefined;
  for (const file of files) {
    if (file.filePath) {
      paths.push(file.filePath);
    } else {
      // Fallback: write file to disk (should not happen in normal flow)
      if (!uploadDir) {
        uploadDir = path.join(workDir, '.yione-uploads');
        if (!fs.existsSync(uploadDir)) {
          fs.mkdirSync(uploadDir, { recursive: true });
        }
      }
      const safeName = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, '_');
      const filePath = path.join(uploadDir, `${Date.now()}-${safeName}`);
      const buffer = Buffer.from(file.data, 'base64');
      fs.writeFileSync(filePath, buffer);
      paths.push(filePath);
    }
  }
  return paths;
}

/**
 * Build a context-enriched prompt by prepending conversation history.
 * Used when SDK session resume is unavailable or fails.
 */
function buildPromptWithHistory(
  prompt: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
): string {
  if (!history || history.length === 0) return prompt;

  const lines: string[] = [
    '<conversation_history>',
    '(This is a summary of earlier conversation turns for context. Tool calls shown here were already executed — do not repeat them or output their markers as text.)',
  ];
  for (const msg of history) {
    // For assistant messages with tool blocks (JSON arrays), extract only the text portions.
    // Tool-use and tool-result blocks are omitted to avoid Claude parroting them as plain text.
    let content = msg.content;
    if (msg.role === 'assistant' && content.startsWith('[')) {
      try {
        const blocks = JSON.parse(content);
        const parts: string[] = [];
        for (const b of blocks) {
          if (b.type === 'text' && b.text) parts.push(b.text);
          // Skip tool_use and tool_result — they were already executed
        }
        content = parts.length > 0 ? parts.join('\n') : '(assistant used tools)';
      } catch {
        // Not JSON, use as-is
      }
    }
    lines.push(`${msg.role === 'user' ? 'Human' : 'Assistant'}: ${content}`);
  }
  lines.push('</conversation_history>');
  lines.push('');
  lines.push(prompt);
  return lines.join('\n');
}

/**
 * Lightweight text generation via the Claude Code SDK subprocess.
 * Uses the same provider/env resolution as streamClaude but without sessions,
 * MCP, permissions, or conversation history. Suitable for simple tasks like
 * generating tool descriptions.
 */
export async function generateTextViaSdk(params: {
  providerId?: string;
  model?: string;
  system: string;
  prompt: string;
  abortSignal?: AbortSignal;
}): Promise<string> {
  const resolved = resolveForClaudeCode(undefined, {
    providerId: params.providerId,
  });

  const sdkEnv: Record<string, string> = { ...process.env as Record<string, string> };
  if (!sdkEnv.HOME) sdkEnv.HOME = os.homedir();
  if (!sdkEnv.USERPROFILE) sdkEnv.USERPROFILE = os.homedir();
  sdkEnv.PATH = getExpandedPath();
  delete sdkEnv.CLAUDECODE;

  if (process.platform === 'win32' && !process.env.CLAUDE_CODE_GIT_BASH_PATH) {
    const gitBashPath = findGitBash();
    if (gitBashPath) sdkEnv.CLAUDE_CODE_GIT_BASH_PATH = gitBashPath;
  }

  const resolvedEnv = toClaudeCodeEnv(sdkEnv, resolved);
  Object.assign(sdkEnv, resolvedEnv);

  const abortController = new AbortController();
  if (params.abortSignal) {
    params.abortSignal.addEventListener('abort', () => abortController.abort());
  }

  // Auto-timeout after 60s to prevent indefinite hangs
  const timeoutId = setTimeout(() => abortController.abort(), 60_000);

  const agentOptions: AgentOptions = {
    cwd: os.homedir(),
    abortController,
    permissionMode: 'bypassPermissions',
    env: sanitizeEnv(sdkEnv),
    settingSources: resolved.settingSources as AgentOptions['settingSources'],
    systemPrompt: params.system,
    maxTurns: 1,
    // Pass API credentials directly from resolved provider config
    apiKey: resolved.provider?.api_key,
    baseURL: resolved.provider?.base_url,
    apiType: resolved.apiType,
  };

  if (params.model) {
    agentOptions.model = params.model;
  }

  const agent = createAgent(agentOptions);

  // Iterate through all messages; the last one with type 'result' has the answer
  let resultText = '';
  try {
    const conversation = agent.query(params.prompt);
    for await (const msg of conversation) {
      if (msg.type === 'result' && msg.subtype === 'success') {
        resultText = (msg as SDKResultMessage).result || '';
      }
    }
  } catch (err) {
    clearTimeout(timeoutId);
    if (abortController.signal.aborted && !(params.abortSignal?.aborted)) {
      throw new Error('SDK query timed out after 60s');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    agent.close().catch(() => { });
  }

  if (!resultText) {
    throw new Error('SDK query returned no result');
  }

  return resultText;
}

export function streamClaude(options: ClaudeStreamOptions): ReadableStream<string> {
  const {
    prompt,
    sessionId,
    sdkSessionId,
    model,
    systemPrompt,
    workingDirectory,
    mcpServers,
    abortController,
    permissionMode,
    files,
    toolTimeoutSeconds = 0,
    conversationHistory,
    onRuntimeStatusChange,
    imageAgentMode,
    bypassPermissions: sessionBypassPermissions,
    thinking,
    effort,
    outputFormat,
    agents,
    agent,
    enableFileCheckpointing,
    context1m,
    generativeUI,
  } = options;

  return new ReadableStream<string>({
    async start(controller) {
      // Resolve provider via the unified resolver. The caller may pass an explicit
      // provider (from resolveProvider().provider), or undefined when 'env' mode is
      // intended. We do NOT fall back to getActiveProvider() here — that's handled
      // inside resolveForClaudeCode() only when no resolution was attempted at all.
      const resolved = resolveForClaudeCode(options.provider, {
        providerId: options.providerId,
        sessionProviderId: options.sessionProviderId,
      });
      console.log('[claude-client] Resolved provider:', {
        hasProvider: !!resolved.provider,
        providerId: resolved.provider?.id,
        apiKey: resolved.provider?.api_key ? '***' : undefined,
        baseURL: resolved.provider?.base_url,
        protocol: resolved.protocol,
        apiType: resolved.apiType,
        hasCredentials: resolved.hasCredentials,
      });

      let sdkAgent: Agent | null = null;
      try {
        const resolvedWorkingDirectory = resolveWorkingDirectory([
          { path: workingDirectory, source: 'requested' },
        ]);

        if (workingDirectory && resolvedWorkingDirectory.source !== 'requested') {
          console.warn(
            `[claude-client] Working directory "${workingDirectory}" is unavailable, falling back to "${resolvedWorkingDirectory.path}"`,
          );
        }

        // Build env for the Claude Code subprocess.
        // Start with process.env (includes user shell env from Electron's loadUserShellEnv).
        // Then overlay any API config the user set in Yi-One settings (optional).
        const sdkEnv: Record<string, string> = { ...process.env as Record<string, string> };

        // Ensure HOME/USERPROFILE are set so Claude Code can find ~/.claude/commands/
        if (!sdkEnv.HOME) sdkEnv.HOME = os.homedir();
        if (!sdkEnv.USERPROFILE) sdkEnv.USERPROFILE = os.homedir();
        // Ensure SDK subprocess has expanded PATH (consistent with Electron mode)
        sdkEnv.PATH = getExpandedPath();

        // Remove CLAUDECODE env var to prevent "nested session" detection.
        // When Yi-One is launched from within a Claude Code CLI session
        // (e.g. during development), the child process inherits this variable
        // and the SDK refuses to start.
        delete sdkEnv.CLAUDECODE;

        // On Windows, auto-detect Git Bash if not already configured
        if (process.platform === 'win32' && !process.env.CLAUDE_CODE_GIT_BASH_PATH) {
          const gitBashPath = findGitBash();
          if (gitBashPath) {
            sdkEnv.CLAUDE_CODE_GIT_BASH_PATH = gitBashPath;
          }
        }

        // Build env from resolved provider
        const resolvedEnv = toClaudeCodeEnv(sdkEnv, resolved);
        // toClaudeCodeEnv returns a full env — merge back into sdkEnv
        // (preserves HOME, USERPROFILE, PATH, Git Bash detection set above)
        Object.assign(sdkEnv, resolvedEnv);

        // Check credentials before creating agent
        const apiKey = resolved.provider?.api_key;
        console.log('[claude-client] Credentials check:', {
          apiKey: apiKey ? '***' : undefined,
          hasCredentials: resolved.hasCredentials,
          willProceed: !!(apiKey || resolved.hasCredentials),
        });
        if (!apiKey && !resolved.hasCredentials) {
          throw new Error('No API credentials configured. Please set up a provider in settings.');
        }


        // Check if dangerously_skip_permissions is enabled globally or per-session
        const globalSkip = getSetting('dangerously_skip_permissions') === 'true';
        const skipPermissions = globalSkip || !!sessionBypassPermissions;

        const agentOptions: AgentOptions = {
          cwd: resolvedWorkingDirectory.path,
          abortController,
          permissionMode: skipPermissions
            ? 'bypassPermissions'
            : ((permissionMode as AgentOptions['permissionMode']) || 'acceptEdits'),
          env: sanitizeEnv(sdkEnv),
          settingSources: resolved.settingSources as AgentOptions['settingSources'],
          // Pass API credentials directly from resolved provider config
          apiKey: resolved.provider?.api_key,
          baseURL: resolved.provider?.base_url,
          apiType: resolved.apiType,
          // Set model from resolved upstream model
          model: model || resolved.upstreamModel || resolved.model,
        };
        // Log options after all settings are applied
        const logAgentOptions = () => ({
          cwd: agentOptions.cwd,
          apiKey: agentOptions.apiKey ? '***' : undefined,
          baseURL: agentOptions.baseURL,
          apiType: agentOptions.apiType,
          model: agentOptions.model,
          hasSystemPrompt: !!systemPrompt,
          thinking: agentOptions.thinking,
          effort: agentOptions.effort,
        });

        if (systemPrompt) {
          // Use preset append mode to keep Claude Code's default system prompt
          // (which includes skills, working directory awareness, etc.)
          agentOptions.systemPrompt = {
            type: 'preset',
            preset: 'default',
            append: systemPrompt,
          };
        }

        // MCP servers: only pass explicitly provided config (e.g. from Yi-One UI).
        // User-level MCP config from ~/.claude.json and ~/.claude/settings.json
        // is now automatically loaded by the SDK via settingSources: ['user', 'project', 'local'].
        if (mcpServers && Object.keys(mcpServers).length > 0) {
          agentOptions.mcpServers = toSdkMcpConfig(mcpServers);
        }

        // Widget guidelines: progressive loading strategy.
        // The system prompt always includes WIDGET_SYSTEM_PROMPT with format rules.
        // The MCP server (detailed design specs) is only registered when the
        // conversation likely involves widget generation — detected by keywords in
        // the user's prompt or existing show-widget output in conversation history.
        // This avoids SDK tool discovery overhead (~1s) on plain text conversations.
        if (generativeUI !== false) {
          const needsWidgetSpecs = (() => {
            const widgetKeywords = /可视化|图表|流程图|时间线|架构图|对比|visualiz|diagram|chart|flowchart|timeline|infographic|interactive|widget|show-widget|hierarchy|dashboard/i;
            // Check current user prompt
            if (widgetKeywords.test(prompt)) return true;
            // Check if conversation already has widgets (resume context)
            if (conversationHistory?.some(m => m.content.includes('show-widget'))) return true;
            // Check explicit widget/image-agent mode
            if (imageAgentMode) return true;
            return false;
          })();

          if (needsWidgetSpecs) {
            const { createWidgetMcpServer } = await import('@/lib/widget-guidelines');
            const widgetServer = createWidgetMcpServer();
            agentOptions.mcpServers = {
              ...(agentOptions.mcpServers || {}),
              'yione-widget': widgetServer,
            };
          }
        }

        // Pass through SDK-specific options from ClaudeStreamOptions
        console.log('[claude-client] Before setting thinking:', { thinking, hasThinking: !!thinking });
        if (thinking) {
          agentOptions.thinking = thinking;
          console.log('[claude-client] Set thinking:', agentOptions.thinking);
        }
        // Always set effort explicitly to prevent user-level ~/.claude/settings.json
        // from injecting 'high' effort via settingSources inheritance.
        // UI-selected effort takes priority; otherwise default to 'medium'.
        agentOptions.effort = effort || 'medium';
        if (outputFormat) {
          agentOptions.outputFormat = outputFormat;
        }
        if (agents) {
          agentOptions.agents = agents as AgentOptions['agents'];
        }
        if (agent) {
          agentOptions.agent = agent;
        }
        if (enableFileCheckpointing) {
          agentOptions.enableFileCheckpointing = true;
        }
        if (context1m) {
          agentOptions.betas = [
            ...(agentOptions.betas || []),
            'context-1m-2025-08-07',
          ];
        }

        // Plugins: loaded by the SDK itself via enabledPlugins in ~/.claude/settings.json.
        // Yi-One does NOT explicitly inject plugins — the SDK reads settingSources
        // ['user', 'project', 'local'] and resolves enabledPlugins on its own,
        // ensuring parity with Claude CLI.

        // Resume session if we have an SDK session ID from a previous conversation turn.
        // Pre-check: verify working_directory exists before attempting resume.
        // Resume depends on session context (cwd/project scope), so if the
        // original working_directory no longer exists, resume will fail.
        let shouldResume = !!sdkSessionId;
        if (shouldResume && workingDirectory && resolvedWorkingDirectory.source !== 'requested') {
          console.warn(
            `[claude-client] Working directory "${workingDirectory}" does not exist, skipping resume`,
          );
          shouldResume = false;
          if (sessionId) {
            try { updateSdkSessionId(sessionId, ''); } catch { /* best effort */ }
          }
          controller.enqueue(formatSSE({
            type: 'status',
            data: JSON.stringify({
              _internal: true,
              resumeFallback: true,
              title: 'Session fallback',
              message: 'Original working directory no longer exists. Starting fresh conversation.',
            }),
          }));
        }
        if (shouldResume) {
          // Emit visible status so the user sees feedback during resume initialization
          controller.enqueue(formatSSE({
            type: 'status',
            data: JSON.stringify({
              notification: true,
              title: 'Resuming session',
              message: 'Reconnecting to previous conversation...',
            }),
          }));
          agentOptions.resume = sdkSessionId;
        }

        // Permission handler: sends SSE event and waits for user response.
        // Note: open-agent-sdk's CanUseToolFn receives (tool, input) only.
        // opts fields (suggestions, decisionReason, blockedPath, toolUseID, signal)
        // are not available and set to undefined.
        agentOptions.canUseTool = async (tool, input) => {
          const toolName = tool.name;
          const permissionRequestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

          const permEvent: PermissionRequestEvent = {
            permissionRequestId,
            toolName,
            toolInput: input as Record<string, unknown>,
            suggestions: undefined,
            decisionReason: undefined,
            blockedPath: undefined,
            toolUseId: '',
            description: undefined,
          };

          // Persist permission request to DB for audit/recovery
          const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString().replace('T', ' ').split('.')[0];
          try {
            createPermissionRequest({
              id: permissionRequestId,
              sessionId,
              sdkSessionId: sdkSessionId || '',
              toolName,
              toolInput: JSON.stringify(input),
              decisionReason: '',
              expiresAt,
            });
          } catch (e) {
            console.warn('[claude-client] Failed to persist permission request to DB:', e);
          }

          // Send permission_request SSE event to the client
          controller.enqueue(formatSSE({
            type: 'permission_request',
            data: JSON.stringify(permEvent),
          }));

          // Notify via Telegram (fire-and-forget)
          notifyPermissionRequest(toolName, input as Record<string, unknown>, telegramOpts).catch(() => { });

          // Notify runtime status change
          onRuntimeStatusChange?.('waiting_permission');

          // Wait for user response (resolved by POST /api/chat/permission)
          // Store original input so registry can inject updatedInput on allow
          const result = await registerPendingPermission(
            permissionRequestId,
            input as Record<string, unknown>,
            abortController?.signal,
          );

          // Restore runtime status after permission resolved
          onRuntimeStatusChange?.('running');

          return result;
        };

        // Telegram notification context for hooks
        const telegramOpts = {
          sessionId,
          sessionTitle: undefined as string | undefined,
          workingDirectory: resolvedWorkingDirectory.path,
        };

        // No agentOptions.hooks — open-agent-sdk is in-process; no subprocess stderr.

        // Build the prompt with file attachments and optional conversation history.
        // When resuming, the SDK has full context so we send the raw prompt.
        // When NOT resuming (fresh or fallback), prepend DB history for context.
        function buildFinalPrompt(useHistory: boolean): string | ContentBlockParam[] {
          const basePrompt = useHistory
            ? buildPromptWithHistory(prompt, conversationHistory)
            : prompt;

          if (!files || files.length === 0) return basePrompt;

          const imageFiles = files.filter(f => isImageFile(f.type));
          const nonImageFiles = files.filter(f => !isImageFile(f.type));

          let textPrompt = basePrompt;
          if (nonImageFiles.length > 0) {
            const workDir = resolvedWorkingDirectory.path;
            const savedPaths = getUploadedFilePaths(nonImageFiles, workDir);
            const fileReferences = savedPaths
              .map((p, i) => `[User attached file: ${p} (${nonImageFiles[i].name})]`)
              .join('\n');
            textPrompt = `${fileReferences}\n\nPlease read the attached file(s) above using your Read tool, then respond to the user's message:\n\n${basePrompt}`;
          }

          if (imageFiles.length > 0) {
            // In imageAgentMode, skip file path references so Claude doesn't
            // try to use built-in tools to analyze images from disk. It will
            // see the images via vision (base64 content blocks) and follow the
            // IMAGE_AGENT_SYSTEM_PROMPT to output image-gen-request blocks.
            // In normal mode, append disk paths so skills can reference them.
            const textWithImageRefs = imageAgentMode
              ? textPrompt
              : (() => {
                const workDir = resolvedWorkingDirectory.path;
                const imagePaths = getUploadedFilePaths(imageFiles, workDir);
                const imageReferences = imagePaths
                  .map((p, i) => `[User attached image: ${p} (${imageFiles[i].name})]`)
                  .join('\n');
                return `${imageReferences}\n\n${textPrompt}`;
              })();

            const contentBlocks: Array<
              | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; data: string } }
              | { type: 'text'; text: string }
            > = [];

            for (const img of imageFiles) {
              contentBlocks.push({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: (img.type || 'image/png') as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
                  data: img.data,
                },
              });
            }

            contentBlocks.push({ type: 'text', text: textWithImageRefs });

            // Return content blocks directly — open-agent-sdk's engine.submitMessage
            // accepts string | any[] where any[] is a content blocks array.
            return contentBlocks as ContentBlockParam[];
          }

          return textPrompt;
        }

        const finalPrompt = buildFinalPrompt(!shouldResume);
        console.log('[claude-client] Final prompt:', typeof finalPrompt === 'string' ? finalPrompt.slice(0, 100) + '...' : '[ContentBlocks]', 'type:', typeof finalPrompt);

        // Create agent (open-agent-sdk is in-process, no subprocess required).
        // Resume is handled internally: if the session file is missing, the agent
        // silently starts fresh without throwing.
        if (shouldResume) {
          agentOptions.resume = sdkSessionId;
          console.log('[claude-client] Resuming session:', sdkSessionId);
        }

        console.log('[claude-client] Final agent options:', logAgentOptions());
        console.log('[claude-client] Creating agent...');
        sdkAgent = createAgent(agentOptions);
        // Register the agent so mode/interrupt routes can call setPermissionMode/interrupt
        registerConversation(sessionId, sdkAgent);

        // For the actual query, use the final prompt
        console.log('[claude-client] Starting query with final prompt...');
        const conversation = sdkAgent.query(
          finalPrompt as unknown as string,  // cast: engine accepts string | any[] for image content
        );

        let tokenUsage: TokenUsage | null = null;
        const pendingTodoWrites = new Map<string, Array<{ content: string; status: string; activeForm?: string }>>();
        let messageCount = 0;
        for await (const message of conversation) {
          messageCount++;
          console.log(`[claude-client] Message #${messageCount} type:`, (message as { type: string }).type);

          if (abortController?.signal.aborted) {
            break;
          }

          switch (message.type) {
            case 'assistant': {
              const assistantMsg = message as SDKAssistantMessage;
              console.log('[claude-client] Received assistant message, blocks:', assistantMsg.message.content.map(b => ({
                type: b.type,
                text: (b as { text?: string }).text?.slice(0, 100),
                thinking: (b as { thinking?: string }).thinking?.slice(0, 100),
                name: (b as { name?: string }).name,
              })));

              // Check all content blocks
              for (const block of assistantMsg.message.content) {
                if (block.type === 'text' && block.text) {
                  // Handle text content - may come in assistant message (not just partial)
                  controller.enqueue(formatSSE({ type: 'text', data: block.text }));
                }

                if (block.type === 'tool_use') {
                  console.log('[claude-client] Tool use:', {
                    id: block.id,
                    name: block.name,
                    input: block.input,
                  });
                  controller.enqueue(formatSSE({
                    type: 'tool_use',
                    data: JSON.stringify({
                      id: block.id,
                      name: block.name,
                      input: block.input,
                    }),
                  }));

                  // Track TodoWrite calls — sync deferred until tool_result confirms success
                  if (block.name === 'TodoWrite') {
                    try {
                      const toolInput = block.input as {
                        todos?: Array<{ content: string; status: string; activeForm?: string }>;
                      };
                      if (toolInput?.todos && Array.isArray(toolInput.todos)) {
                        pendingTodoWrites.set(block.id, toolInput.todos);
                      }
                    } catch (e) {
                      console.warn('[claude-client] Failed to parse TodoWrite input:', e);
                    }
                  }
                }

                // Handle thinking/reasoning blocks when thinking mode is enabled
                if (block.type === 'thinking' && block.thinking) {
                  controller.enqueue(formatSSE({
                    type: 'reasoning',
                    data: block.thinking,
                  }));
                }
              }
              break;
            }

            case 'tool_result': {
              // open-agent-sdk emits tool results as top-level tool_result messages
              const toolResultMsg = message as { type: 'tool_result'; result: { tool_use_id: string; tool_name: string; output: string } };
              const { tool_use_id, output } = toolResultMsg.result;
              console.log('[claude-client] Tool result:', {
                tool_use_id,
                tool_name: toolResultMsg.result.tool_name,
                output: output?.slice(0, 200),
              });
              controller.enqueue(formatSSE({
                type: 'tool_result',
                data: JSON.stringify({
                  tool_use_id,
                  content: output,
                  is_error: false,
                }),
              }));

// Deferred TodoWrite sync: only emit task_update after successful execution
              if (pendingTodoWrites.has(tool_use_id)) {
                const todos = pendingTodoWrites.get(tool_use_id)!;
                pendingTodoWrites.delete(tool_use_id);
                controller.enqueue(formatSSE({
                  type: 'task_update',
                  data: JSON.stringify({
                    session_id: sessionId,
                    todos: todos.map((t, i) => ({
                      id: String(i),
                      content: t.content,
                      status: t.status,
                      activeForm: t.activeForm || '',
                    })),
                  }),
                }));
              }
              // Note: rewind_point removed — open-agent-sdk does not emit user messages
              // in the stream, so there is no equivalent of parent_tool_use_id === null.
              break;
            }

            case 'partial_message': {
              const partialMsg = message as SDKPartialMessage;
              if (partialMsg.partial.type === 'text' && partialMsg.partial.text) {
                controller.enqueue(formatSSE({ type: 'text', data: partialMsg.partial.text }));
              }
              break;
            }

            case 'system': {
              const sysMsg = message as {
                type: 'system';
                subtype?: string;
                session_id?: string;
                model?: string;
                tools?: unknown;
              };
              if ('subtype' in sysMsg) {
                if (sysMsg.subtype === 'init') {
                  const initMsg = sysMsg as typeof sysMsg & {
                    slash_commands?: unknown;
                    skills?: unknown;
                    plugins?: Array<{ name: string; path: string }>;
                    mcp_servers?: unknown;
                    output_style?: string;
                  };
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      session_id: sysMsg.session_id,
                      model: sysMsg.model,
                      requested_model: model,
                      tools: sysMsg.tools,
                      slash_commands: initMsg.slash_commands,
                      skills: initMsg.skills,
                      plugins: initMsg.plugins,
                      mcp_servers: initMsg.mcp_servers,
                      output_style: initMsg.output_style,
                    }),
                  }));

                  // Cache loaded plugins from init meta for cross-reference in skills route.
                  // Always set — including empty array — so stale data from a previous
                  // session that had plugins doesn't leak into a session without plugins.
                  setCachedPlugins(resolved.provider?.id || '', Array.isArray(initMsg.plugins) ? initMsg.plugins : []);
                } else if (sysMsg.subtype === 'status') {
                  // open-agent-sdk status messages carry a plain 'message' string.
                  // mode_changed events are not emitted by open-agent-sdk.
                  void sysMsg; // suppress unused variable warning
                } else if (sysMsg.subtype === 'task_notification') {
                  // Agent task completed/failed/stopped — surface as notification
                  const taskMsg = sysMsg as typeof sysMsg & {
                    status: string; message?: string; task_id: string;
                  };
                  const title = taskMsg.status === 'completed' ? 'Task completed' : `Task ${taskMsg.status}`;
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      notification: true,
                      title,
                      message: taskMsg.message || '',
                    }),
                  }));
                  notifyGeneric(title, taskMsg.message || '', telegramOpts).catch(() => { });
                }
              }
              break;
            }

            case 'result': {
              const resultMsg = message as SDKResultMessage;
              console.log('[claude-client] Received result (raw):', JSON.stringify(resultMsg, null, 2));
              console.log('[claude-client] Received result (fields):', {
                subtype: resultMsg.subtype,
                is_error: resultMsg.is_error,
                num_turns: resultMsg.num_turns,
                hasResult: !!resultMsg.result,
                resultPreview: resultMsg.result?.slice(0, 100),
                resultKeys: Object.keys(resultMsg),
              });
              tokenUsage = extractTokenUsage(resultMsg);
              controller.enqueue(formatSSE({
                type: 'result',
                data: JSON.stringify({
                  subtype: resultMsg.subtype,
                  is_error: resultMsg.is_error,
                  num_turns: resultMsg.num_turns,
                  duration_ms: resultMsg.duration_ms,
                  usage: tokenUsage,
                  session_id: resultMsg.session_id,
                }),
              }));
              // Notify on conversation-level errors (e.g. rate limit, auth failure)
              if (resultMsg.is_error) {
                const errTitle = 'Conversation error';
                const errMsg = resultMsg.subtype || 'The conversation ended with an error';
                controller.enqueue(formatSSE({
                  type: 'status',
                  data: JSON.stringify({ notification: true, title: errTitle, message: errMsg }),
                }));
                notifyGeneric(errTitle, errMsg, telegramOpts).catch(() => { });
              }
              break;
            }

            default: {
              if ((message as { type: string }).type === 'keep_alive') {
                controller.enqueue(formatSSE({ type: 'keep_alive', data: '' }));
              }
              break;
            }
          }
        }

        controller.enqueue(formatSSE({ type: 'done', data: '' }));
        controller.close();
      } catch (error) {
        // Gracefully handle user-initiated abort (stop button) — do not classify
        // as an error. The SDK async iterator throws when the AbortController
        // signal fires, but this is expected behavior, not a provider/process crash.
        if (error instanceof DOMException && error.name === 'AbortError') {
          console.info('[claude-client] Stream aborted by client (stop button)');
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
          controller.close();
          return;
        }
        // Also check for Node.js-style abort errors that may not be DOMException
        const isAbort = abortController?.signal.aborted ||
          (error instanceof Error && (
            error.message === 'The operation was aborted' ||
            error.message === 'aborted' ||
            error.name === 'AbortError'
          ));
        if (isAbort) {
          console.info('[claude-client] Stream aborted (detected via signal or message)');
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
          controller.close();
          return;
        }
        // Check if the session was explicitly interrupted via the interrupt API.
        // When the user clicks Stop, the frontend calls /api/chat/interrupt which
        // marks the session. The SDK process may then exit with code 1, which
        // looks like a PROCESS_CRASH but is actually a graceful user-initiated stop.
        if (sessionId && wasSessionInterrupted(sessionId)) {
          clearSessionInterrupted(sessionId);
          console.info('[claude-client] Stream interrupted via interrupt API (stop button)');
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
          controller.close();
          return;
        }

        const rawMessage = error instanceof Error ? error.message : 'Unknown error';
        // Log full error details for debugging (visible in terminal / dev tools)
        const stderrContent = error instanceof Error ? (error as { stderr?: string }).stderr : undefined;
        console.error('[claude-client] Stream error:', {
          message: rawMessage,
          stack: error instanceof Error ? error.stack : undefined,
          cause: error instanceof Error ? (error as { cause?: unknown }).cause : undefined,
          stderr: stderrContent,
          code: error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined,
        });
        console.error('[claude-client] Full error object:', error);

        // Classify the error using structured pattern matching
        const classified = classifyError({
          error,
          stderr: stderrContent,
          providerName: resolved.provider?.name,
          baseUrl: resolved.provider?.base_url ?? undefined,
          hasImages: files && files.some(f => isImageFile(f.type)),
          thinkingEnabled: !!thinking,
          context1mEnabled: !!context1m,
          effortSet: !!effort,
        });

        // Send structured error JSON so frontend can parse category + hints
        // Falls back gracefully for older frontends that only read raw text
        const errorMessage = formatClassifiedError(classified);
        controller.enqueue(formatSSE({
          type: 'error',
          data: JSON.stringify({
            category: classified.category,
            userMessage: classified.userMessage,
            actionHint: classified.actionHint,
            retryable: classified.retryable,
            providerName: classified.providerName,
            details: classified.details,
            rawMessage: classified.rawMessage,
            // Include formatted text for backward compatibility
            _formattedMessage: errorMessage,
          }),
        }));
        controller.enqueue(formatSSE({ type: 'done', data: '' }));

        // Always clear sdk_session_id on crash so the next message starts fresh.
        // Even for fresh sessions — the SDK may emit a session_id via status
        // event before crashing, which gets persisted by consumeStream/SSE
        // handlers. Leaving it would cause repeated resume failures.
        if (sessionId) {
          try {
            updateSdkSessionId(sessionId, '');
            console.warn('[claude-client] Cleared stale sdk_session_id for session', sessionId);
          } catch {
            // best effort
          }
        }

        controller.close();
      } finally {
        unregisterConversation(sessionId);
        // Close agent (flushes MCP connections, persists session if configured)
        sdkAgent?.close().catch(() => { });
      }
    },

    cancel() {
      abortController?.abort();
    },
  });
}
