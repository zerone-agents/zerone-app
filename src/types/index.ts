// ==========================================
// User / Auth Types
// ==========================================

export interface User {
  id: string;
  username: string;
  email: string | null;
  display_name: string | null;
  tenant_id: string | null;
  org_id: string | null;
  roles: string[];
  permissions: string[];
  created_at: string;
  updated_at: string;
}

export interface AuthResponse {
  success: boolean;
  data: {
    access_token: string;
    refresh_token: string;
    id_token: string;
    token_type: 'Bearer';
    expires_in: number;
    service_endpoint: string;
    user: UserInfo;
  } | null;
}

export interface UserInfo {
  id: string;
  username: string;
  email: string;
  display_name: string;
  tenant_id: string;
  org_id: string;
  avatar?: string;
  roles: string[];
  permissions: string[];
}

export type LoginPresentation =
  | { kind: 'password'; deploymentName: string }
  | { kind: 'browser'; deploymentName: string };

export type LoginCommand =
  | { kind: 'password'; username: string; password: string }
  | { kind: 'browser' };

export interface AuthAccountSyncSettled {
  revision: number;
  requestSeq: number;
  accountKey: string | null;
  verified: boolean;
  ok: boolean;
  applied: boolean;
  status: number;
}

export interface AuthAccountSyncStateSnapshot {
  revision: number;
  latest: AuthAccountSyncSettled | null;
  /** Latest sync request seq issued by main; only a latest receipt for this seq is current. */
  latestRequestSeq: number;
}

export type AuthState =
  | { status: 'checking' }
  | { status: 'authenticated'; user: UserInfo }
  | {
      status: 'signed_out';
      reason:
        | 'no_session'
        | 'session_expired'
        | 'invalid_credentials'
        | 'login_rate_limited'
        | 'auth_protocol_error';
    }
  | { status: 'uninitialized' }
  | {
      status: 'unavailable';
      reason: 'auth_server_unavailable' | 'auth_temporarily_unavailable';
    }
  | {
      status: 'misconfigured';
      reason:
        | 'deployment_config_invalid'
        | 'auth_mode_mismatch'
        | 'deployment_binding_failed';
    };

// ==========================================
// Remote Agent Types (from backend API)
// ==========================================

/** Localized string from backend */
export interface LocalizedName {
  zh: string;
  en?: string;
}

/** Backend agent configuration */
export interface AgentConfig {
  systemPrompt: string;
  allowedTools: string[];
  permissionMode: 'auto' | 'plan' | 'bypassPermissions';
  maxTurns: number;
  defaultSkills: string[];
  title: LocalizedName;
  description: LocalizedName;
  /** Phosphor icon name, e.g. "ChatCircleDots" */
  iconName: string;
  /** Background color for icon container, e.g. "#EBF0FF" */
  iconBgColor: string;
  /** Icon foreground color, e.g. "#3B82F6" */
  iconColor: string;
}

  /** Full agent object from GET /api/v1/agents (normalized from backend response) */
export interface RemoteAgent {
  /** String identifier used in URLs and session storage (maps to backend `name`) */
  id: string;
  name: string;
  contentHash: string;
  config: AgentConfig;
  subagents: string[];
  tools: string[];
  skills: string[];
  enabled: boolean;
  isDefault: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** Lightweight manifest entry from GET /api/v1/agents/manifest */
export interface AgentManifestEntry {
  id: string;
  contentHash: string;
}

// ==========================================
// Agent Activation Types
// ==========================================

/** Per-agent activation state for cloud skill download tracking */
export type AgentActivationStatus = 'pending' | 'downloading' | 'activated' | 'error';

/** Per-skill download status within an agent */
export type SkillDownloadStatus = 'pending' | 'downloading' | 'done' | 'skipped' | 'error';

export interface AgentActivationState {
  status: AgentActivationStatus;
  skillStatuses: Record<string, SkillDownloadStatus>;
  error?: string;
  completedCount: number;
  totalCount: number;
}

/** Response from GET /api/v1/skills/:name */
export interface BackendSkillMeta {
  id: number;
  name: string;
  type: string;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  url: string;
  fileHash: string;
  fileSize: number;
  createdAt: string;
  updatedAt: string;
}

// ==========================================
// Database Models
// ==========================================

export interface ChatSession {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  model: string;
  model_selection_id: string;
  /** Session-scoped reasoning effort. Empty when the selected model does not support it. */
  effort?: string;
  system_prompt: string;
  working_directory: string;
  sdk_session_id: string; // Agent SDK session ID for resume
  project_name: string;
  status: 'active' | 'archived';
  hidden?: number;
  mode?: 'code' | 'plan' | 'ask';
  needs_approval?: boolean;
  provider_name: string;
  provider_id: string;
  sdk_cwd: string;
  runtime_status: string;
  runtime_updated_at: string;
  runtime_error: string;
  permission_profile?: 'default' | 'relaxed' | 'full_access';
  agent_id?: string;
  workspace_directory: string; // Auto-created workspace directory (~/.zerone/workspace/{sessionId})
  is_user_bound: boolean; // Whether user has bound a project directory
  pinned?: boolean;
}

export type PermissionProfile = 'default' | 'relaxed' | 'full_access';

export interface LastConversationConfig {
  agentId: string;
  providerId: string;
  modelSelectionId: string;
  model: string;
  effort: string;
  permissionProfile: PermissionProfile;
  updatedAt: string;
}

export interface LastConversationConfigResponse {
  config?: LastConversationConfig;
}

// ==========================================
// Project / File Types
// ==========================================

export interface ProjectInfo {
  path: string;
  name: string;
  files_count: number;
  last_modified: string;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileTreeNode[];
  size?: number;
  extension?: string;
  loaded?: boolean;
  isSymlink?: boolean;
}

export interface FilePreview {
  path: string;
  type: 'text' | 'image' | 'pdf' | 'unsupported' | 'docx';
  // Text content
  content?: string;
  language?: string;
  line_count?: number;
  // Image/PDF content
  mimeType?: string;
  data?: string; // base64
}

// ==========================================
// Skill / Command Types
// ==========================================

// ==========================================
// Popover / Command Input Types
// ==========================================

import type { TranslationKey } from '@/i18n';
import type { ComponentType, SVGAttributes, RefAttributes } from 'react';
import type { AuthStyle, CatalogModel, Protocol } from '@/lib/provider-catalog';

/** Generic icon component type — compatible with Phosphor, Lucide, or any SVG icon. */
export type IconComponent = ComponentType<
  SVGAttributes<SVGSVGElement> & RefAttributes<SVGSVGElement> & { size?: number | string; className?: string }
>;

/** Shared model for popover items (file mentions, CLI tools). */
export interface PopoverItem {
  skillSourceId?: string;
  label: string;
  value: string;
  description?: string;
  descriptionKey?: TranslationKey;
  source?: 'global' | 'project' | 'installed' | 'sdk';
  icon?: IconComponent;
  action?: 'compact' | 'undo';
}

/** Which popover is currently active in the command input. */
export type PopoverMode = 'file' | 'skill' | null;

/** Active badge shown above the textarea (Skill). */
export interface CliBadge {
  skillSourceId?: string;
  id: string;
  name: string;
  type: 'skill';
}

/** A detected CLI tool available for use. */
export interface CliToolItem {
  id: string;
  name: string;
  version: string | null;
  summary: string;
}

// ==========================================
// Task Types
// ==========================================

export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

export interface TaskItem {
  id: string;
  session_id: string;
  title: string;
  status: TaskStatus;
  description: string | null;
  source: 'user' | 'sdk';
  created_at: string;
  updated_at: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalInputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

export interface Message {
  durationMs?: number;
  /** Exact SDK versions represented by this display unit; absent for runtime events. */
  sources?: import('../lib/session-store/types').MessageIdentity[];
  /** App runtime events represented by this display unit; never SDK message identities. */
  runtimeEventIds?: string[];
  /** Source block offsets after interleaving UI-only runtime events; parallel to sources. */
  sourceBlockOffsets?: number[];
  /** Last normal SDK message usable for fork. Null disables fork; undefined preserves legacy cache behavior. */
  forkSource?: import('../lib/session-store/types').MessageIdentity | null;
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'error';
  content: string; // JSON string of MessageContentBlock[] for structured content
  created_at: string;
  sdk_checkpoint_uuid?: string | null;
  hidden?: number;
  _rowid?: number; // SQLite rowid, used for cursor pagination
  /** Client-only send boundary: these existing user IDs cannot acknowledge this optimistic input. */
  _optimisticBaselineUserIds?: string[];
  /** UI send acknowledged by an SDK input checkpoint, independently of the reply. */
  _clientMessageId?: string;
  /** Local copy of an accepted input missing from the SDK transcript. Never replay automatically. */
  _recoveredInput?: { clientMessageId: string; hasAttachments?: boolean };
  token_usage?: TokenUsage | null;
  feedback?: 'positive' | 'negative' | null;
  sdk_message_id?: string | null;
}

// Structured message content blocks (stored as JSON in messages.content)
export type MessageContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; reasoning: string; duration?: number }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean; metadata?: unknown }
  | { type: 'code'; language: string; code: string }
  | { type: 'compact'; phase?: string; summary?: string; content?: string; error?: string; compacted?: boolean; duration?: number }
  | { type: 'warning'; content: string }
  | { type: 'skill'; name: string };

/** Compact streaming phases. `boundary` marks an auto-compact replay boundary; `failed` a failed compaction (#195). */
export type CompactPhase = 'start' | 'progress' | 'end' | 'boundary' | 'failed';

/** Payload carried by `compact` runtime events and compact block updates (#195). */
export interface CompactStreamPayload {
  phase: CompactPhase;
  text?: string;
  summary?: string;
  /** Sanitized provider error — present only on a failed terminal. */
  error?: string;
  /** `false` on a nothing-to-compact terminal — the success label requires `compacted: true`. */
  compacted?: boolean;
}

/** Terminal compact phases — a compact block reaching either is finalized. */
export function isTerminalCompactPhase(phase: string | undefined): boolean {
  return phase === 'end' || phase === 'failed';
}

// Helper to parse message content - returns blocks or wraps plain text
export function parseMessageContent(content: string): MessageContentBlock[] {
  try {
    const parsed = JSON.parse(content);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Not JSON, treat as plain text
  }
  return [{ type: 'text', text: content }];
}

export interface Setting {
  id: number;
  key: string;
  value: string;
}

// ==========================================
// API Provider Types
// ==========================================

export interface ApiProvider {
  id: string;
  name: string;
  protocol: Protocol;
  base_url: string | null;
  api_key: string | null;
  sort_order: number;
  headers_json: string | null;
  role_models_json: string | null;
  options_json: string | null;
  notes: string | null;
  preset_key: string | null;
  is_builtin: number;
  created_at: string;
  updated_at: string;
}

export interface ProviderModelEntry {
  value: string;
  selectionId: string;
  label: string;
  contextWindow?: number;
  description?: string;
  /** Reasoning effort levels supported by this model. Absent when unsupported. */
  efforts?: string[];
  supportsAdaptiveThinking?: boolean;
  capabilities?: Record<string, unknown>;
  variants?: Record<string, unknown>;
}

export interface ProviderModelGroup {
  provider_id: string;
  provider_name: string;
  models: ProviderModelEntry[];
}

export interface ProviderModel {
  id: string;
  provider_id: string;
  model_id: string;
  display_name: string;
  capabilities_json: string;
  variants_json: string;
  sort_order: number;
  enabled: number; // SQLite boolean
  created_at: string;
}

export interface CreateProviderRequest {
  name?: string;
  protocol?: Protocol;
  base_url?: string;
  api_key?: string;
  sort_order?: number;
  headers_json?: string;
  role_models_json?: string;
  options_json?: string;
  notes?: string;
  preset_key?: string;
  is_builtin?: number;
}

export interface CustomModelEntry {
  modelId: string;
  displayName?: string;
  contextWindow?: number;
  efforts?: string[];
}

export interface UpdateProviderRequest {
  name?: string;
  protocol?: Protocol;
  base_url?: string;
  api_key?: string;
  sort_order?: number;
  headers_json?: string;
  role_models_json?: string;
  options_json?: string;
  notes?: string;
  preset_key?: string;
  custom_models?: CustomModelEntry[];
}

export interface RemoteProviderField {
  key: string;
  label?: string;
  labelEn?: string;
  type: 'text' | 'password' | 'select';
  placeholder?: string;
  placeholderEn?: string;
  required?: boolean;
  secret?: boolean;
  options?: { label: string; value: string }[];
}

export interface RemoteProviderPreset {
  id: number;
  key: string;
  name: string;
  description: string;
  descriptionEn: string;
  protocol: Protocol;
  authStyle: AuthStyle;
  baseUrl: string;
  defaultModels: CatalogModel[];
  fields: RemoteProviderField[];
  iconKey: string;
  builtin: boolean;
  lockedApiKey: string;
  createdAt: string;
  updatedAt: string;
}

/** Provider options stored in options_json (per-provider) or settings (global) */
export interface ProviderOptions {
  /** Global default model ID — used for new sessions */
  default_model?: string;
  /** Global default model's provider-local catalogue selection identity */
  default_model_selection_id?: string;
  /** Global default model's provider ID — which provider the default model belongs to */
  default_model_provider?: string;
}

export interface ProvidersResponse {
  providers: ApiProvider[];
}

export interface ProviderResponse {
  provider: ApiProvider;
}

// ==========================================
// Scene Types (cached from middle-ground /api/v1/scenes)
// ==========================================

export interface RemoteScene {
  id: number | string;
  title: string;
  titleEn?: string;
  prompt: string;
  promptEn?: string;
  agent?: string;
  enabled?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

// ==========================================
// API Request Types
// ==========================================

export interface CreateSessionRequest {
  title?: string;
  model?: string;
  model_selection_id?: string;
  effort?: string;
  system_prompt?: string;
  working_directory?: string;
  mode?: string;
  provider_id?: string;
  permission_profile?: string;
  agent_id?: string;
  hidden?: boolean;
}

export interface SendMessageRequest {
  session_id: string;
  content: string;
  model?: string;
  mode?: string;
  provider_id?: string;
}

export interface UpdateMCPConfigRequest {
  mcpServers: Record<string, MCPServerConfig>;
}

export interface AddMCPServerRequest {
  name: string;
  server: MCPServerConfig;
}

export interface UpdateSettingsRequest {
  settings: SettingsMap;
}

// --- File API ---

export interface FileTreeRequest {
  dir: string;
  depth?: number; // default 1 (lazy loading)
}

export interface FilePreviewRequest {
  path: string;
  maxLines?: number; // default 200
}

// --- Task API ---

export interface CreateTaskRequest {
  session_id: string;
  title: string;
  description?: string;
}

export interface UpdateTaskRequest {
  title?: string;
  status?: TaskStatus;
  description?: string;
}

// ==========================================
// API Response Types
// ==========================================

export interface SessionsResponse {
  sessions: ChatSession[];
}

export interface SessionResponse {
  session: ChatSession;
}

export interface MessagesResponse {
  messages: Message[];
  hasMore?: boolean;
  nextCursor?: string;
}

export interface SuccessResponse {
  success: true;
}

export interface ErrorResponse {
  error: string;
  /** Machine-readable error code for client-side branching (e.g. offering a
   *  "force load" path on FILE_TOO_LARGE). Optional — most errors don't set it. */
  code?: string;
}

export interface SettingsResponse {
  settings: SettingsMap;
}

export interface MCPConfigResponse {
  mcpServers: Record<string, MCPServerConfig>;
}

// --- File API Responses ---

export interface FileTreeResponse {
  tree: FileTreeNode[];
  root: string;
}

export interface FilePreviewResponse {
  preview: FilePreview;
}

// --- File Content API ---
export interface FileContentRequest {
  path: string;
}

export interface FileContentResponse {
  content: string;
  language?: string;
}

// --- File Write API ---
export interface FileWriteRequest {
  path: string;
  content: string;
}

export interface FileWriteResponse {
  success: boolean;
}

// --- Task API Responses ---

export interface TasksResponse {
  tasks: TaskItem[];
}

export interface TaskResponse {
  task: TaskItem;
}

// --- Git API Responses ---

export interface GitCommit {
  hash: string;
  subject: string;
  author: string;
  committedAt: string;
  tags: string[];
  unpushed?: boolean;
}

export interface GitChangedFile {
  path: string;
  status: string;
  additions?: number;
  deletions?: number;
}

export interface GitCommitFilesResponse {
  files: GitChangedFile[];
}

export interface GitStatusResponse {
  isRepo: boolean;
  branch: string | null;
  localBranches: string[];
  detached: boolean;
  dirty: boolean;
  changedFiles: GitChangedFile[];
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  recentCommits: GitCommit[];
  historyKey?: string;
  hasMoreCommits?: boolean;
}

/** Unchanged lines omitted from a patch, with one-based coordinates on both sides. */
export interface GitDiffContext {
  oldStart: number;
  newStart: number;
  lines: string[];
}

export interface GitFileDiffResponse {
  path: string;
  oldPath?: string;
  status: string;
  diff: string;
  /** Indexed by hunk. A gap between hunks belongs to the following hunk. */
  context?: { before?: GitDiffContext; after?: GitDiffContext }[];
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
}

// ==========================================
// Agent runtime events
// ==========================================

export type AgentRuntimeEventType =
  | 'text'               // text content delta
  | 'reasoning'          // thinking/reasoning content
  | 'tool_use'           // tool invocation info
  | 'tool_use_pending'   // tool_use started streaming (before full params arrive)
  | 'tool_result'        // tool execution result
  | 'tool_output'        // streaming tool output (stderr from SDK process)
  | 'tool_timeout'       // tool execution timed out
  | 'compact'            // auto-compact streaming event (start/progress/end)
  | 'status'             // status update (connected, notification, etc.)
  | 'result'             // final result with usage stats
  | 'usage'              // per-turn token usage (progressive, from SDKAssistantMessage)
  | 'error'              // error occurred
  | 'permission_request' // permission approval needed
  | 'permission_resolved' // permission response accepted; clear runtime prompt
  | 'user_question'      // AskUserQuestion tool waiting for user input
  | 'question_resolved'  // AskUserQuestion response accepted; clear runtime prompt
  | 'mode_changed'       // SDK permission mode changed (e.g. plan → code)
  | 'task_update'        // SDK TodoWrite task sync
  | 'subagent_done'     // subagent (Task/MultiTask child) finished — carries task_index
  | 'keep_alive'         // SDK keep-alive heartbeat (resets idle timer)
  | 'stopped'            // backend force-stopped after interrupt timeout
  | 'assistant_uuid'     // SDK assistant message UUID (for fork support)
  | 'done';              // stream complete

export interface AgentRuntimeEvent {
  type: AgentRuntimeEventType;
  data: string;
  parent_tool_use_id?: string;
  /** MultiTask 子任务索引（仅 subagent 事件携带） */
  task_index?: number;
  /** MultiTask 子任务描述（仅 subagent 事件携带） */
  task_description?: string;
}

// ==========================================
// Permission Types
// ==========================================

export interface PermissionSuggestion {
  type: string;
  rules?: Array<{ toolName: string; ruleContent?: string }>;
  behavior?: string;
  destination?: string;
}

export type PermissionDecision = 'allow' | 'allow_session' | 'deny';

export interface PermissionRequestEvent {
  permissionRequestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  riskLevel?: 'high' | 'medium' | 'low';
  pathOutside?: { path: string; workspace: string };
  suggestions?: PermissionSuggestion[];
  decisionReason?: string;
  blockedPath?: string;
  toolUseId: string;
  description?: string;
}

export interface PermissionResponseRequest {
  permissionRequestId: string;
  decision: {
    behavior: 'allow' | 'allow_session';
    updatedPermissions?: PermissionSuggestion[];
    updatedInput?: Record<string, unknown>;
  } | {
    behavior: 'deny';
    message?: string;
  };
}

export interface McpRetryPolicy {
  /** Maximum number of initialization retries. */
  maxRetries?: number;
  /** Initialization timeout in milliseconds. */
  timeoutMs?: number;
}

export interface MCPServerConfig {
  /** false exposes tool schemas on the first turn. Omit to inherit the SDK default. */
  deferred?: boolean;
  /** SDK policy for stdio server diagnostics; omitted keeps the SDK default. */
  stderr?: 'inherit' | 'ignore';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  type?: 'stdio' | 'sse' | 'http' | 'streamable_http' | 'streamable-http';
  transport?: 'stdio' | 'sse' | 'http' | 'streamable_http' | 'streamable-http';
  url?: string;
  headers?: Record<string, string>;
  /** Persistent enable/disable. undefined or true = enabled; false = disabled. */
  enabled?: boolean;
  /** Retry policy for MCP server initialization. */
  retryPolicy?: McpRetryPolicy;
}

export interface MCPConfig {
  mcpServers: Record<string, MCPServerConfig>;
}

// Backward-compatible alias
export type MCPServer = MCPServerConfig;

// ==========================================
// Settings Types
// ==========================================

export interface SettingsMap {
  [key: string]: string;
}

// Well-known setting keys
export const SETTING_KEYS = {
  DEFAULT_MODEL: 'default_model',
  THEME: 'theme',
  PERMISSION_MODE: 'permission_mode',
  MAX_THINKING_TOKENS: 'max_thinking_tokens',
  ASSISTANT_WORKSPACE_PATH: 'assistant_workspace_path',
} as const;

// ==========================================
// Setup Center Types
// ==========================================

export type SetupCardStatus = 'not-configured' | 'completed' | 'skipped' | 'needs-fix';
export interface SetupState {
  completed: boolean;
  provider: SetupCardStatus;
  project: SetupCardStatus;
  defaultProject?: string;
}

// ==========================================
// Reference Image Types (for image generation)
// ==========================================

export interface ReferenceImage {
  mimeType: string;
  data?: string;       // base64 (user upload)
  localPath?: string;  // file path (generated result)
}

// ==========================================
// File Attachment Types
// ==========================================

export interface FileAttachment {
  id: string;
  name: string;
  type: string; // MIME type
  size: number;
  data: string; // base64 encoded content
  filePath?: string;
  sourcePath?: string;
}

// Check if a MIME type is an image
export function isImageFile(type: string): boolean {
  return type.startsWith('image/');
}

// Format bytes into human-readable size
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

// ==========================================
// Classified Error Types (from error-classifier)
// ==========================================

export type { ErrorCategory, ClassifiedError } from '@/lib/error-classifier';

// ==========================================
// Agent Client Types
// ==========================================

// ==========================================
// Batch Image Generation Types
// ==========================================

export type MediaJobStatus = 'draft' | 'planning' | 'planned' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
export type MediaJobItemStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface MediaJob {
  id: string;
  session_id: string | null;
  status: MediaJobStatus;
  doc_paths: string;       // JSON array of file paths
  style_prompt: string;
  batch_config: string;    // JSON of BatchConfig
  total_items: number;
  completed_items: number;
  failed_items: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface MediaJobItem {
  id: string;
  job_id: string;
  idx: number;
  prompt: string;
  aspect_ratio: string;
  image_size: string;
  model: string;
  tags: string;            // JSON array of strings
  source_refs: string;     // JSON array of strings
  status: MediaJobItemStatus;
  retry_count: number;
  result_media_generation_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface MediaContextEvent {
  id: string;
  session_id: string;
  job_id: string;
  payload: string;         // JSON object
  sync_mode: 'manual' | 'auto_batch';
  synced_at: string | null;
  created_at: string;
}

export interface BatchConfig {
  concurrency: number;     // max parallel image generations (default: 2)
  maxRetries: number;      // max retry attempts per item (default: 2)
  retryDelayMs: number;    // base delay for exponential backoff (default: 2000)
}

export interface PlannerItem {
  prompt: string;
  aspectRatio: string;
  resolution: string;
  tags: string[];
  sourceRefs: string[];
}

export interface PlannerOutput {
  summary: string;
  items: PlannerItem[];
}

export type JobProgressEventType =
  | 'item_started'
  | 'item_completed'
  | 'item_failed'
  | 'item_retry'
  | 'job_completed'
  | 'job_paused'
  | 'job_cancelled';

export interface JobProgressEvent {
  type: JobProgressEventType;
  jobId: string;
  itemId?: string;
  itemIdx?: number;
  progress: {
    total: number;
    completed: number;
    failed: number;
    processing: number;
  };
  error?: string;
  retryCount?: number;
  mediaGenerationId?: string;
  timestamp: string;
}

// --- Batch Image Gen API Types ---

export interface CreateMediaJobRequest {
  sessionId?: string;
  items: Array<{
    prompt: string;
    aspectRatio?: string;
    imageSize?: string;
    model?: string;
    tags?: string[];
    sourceRefs?: string[];
  }>;
  batchConfig?: Partial<BatchConfig>;
  stylePrompt?: string;
  docPaths?: string[];
}

export interface PlanMediaJobRequest {
  docPaths?: string[];
  docContent?: string;
  stylePrompt: string;
  sessionId?: string;
  count?: number;
}

export interface UpdateMediaJobItemsRequest {
  items: Array<{
    id: string;
    prompt?: string;
    aspectRatio?: string;
    imageSize?: string;
    tags?: string[];
  }>;
}

export interface MediaJobResponse {
  job: MediaJob;
  items: MediaJobItem[];
}

export interface MediaJobListResponse {
  jobs: MediaJob[];
}

// ==========================================
// Stream Session Manager Types
// ==========================================

export interface ToolUseInfo {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultInfo {
  tool_use_id: string;
  content: string;
  is_error?: boolean;
  metadata?: unknown;
}

export interface StreamingBlock {
  type: 'text' | 'reasoning' | 'tool_use' | 'tool_result' | 'compact' | 'warning';
  id: string;
  content: string;
  toolName?: string;
  toolId?: string;
  isStreaming?: boolean;
  isPending?: boolean;
  isError?: boolean;
  durationMs?: number;
  _startedAt?: number;
  parentToolUseId?: string;
  /** MultiTask 子任务索引（同一 parentToolUseId 下区分多个并行子代理） */
  taskIndex?: number;
  /** MultiTask 子任务描述 */
  taskDescription?: string;
  retryAttempt?: number;
  /** 标记该 block 是子代理完成 marker（不是真实 tool_result，仅供状态判定） */
  isDoneMarker?: boolean;
  /** SDK 0.8+ reports an explicit per-subtask terminal status. */
  subtaskStatus?: 'completed' | 'failed' | 'aborted';
  children?: StreamingBlock[];
  agentName?: string;
  compactPhase?: CompactPhase;
  compactSummary?: string;
  compactError?: string;
  /** `false` marks a nothing-to-compact terminal — never a success. */
  compacted?: boolean;
  metadata?: unknown;
}

export type StreamPhase = 'active' | 'completed' | 'error' | 'stopped' | 'reconnecting';

export interface UserQuestionOption {
  label: string;
  description?: string;
}

export interface PendingUserQuestion {
  questionId: string;
  question: string;
  options?: UserQuestionOption[];
  multiSelect?: boolean;
}

export interface SessionStreamSnapshot {
  sessionId: string;
  phase: StreamPhase;
  streamingContent: string;
  streamingReasoning: string;
  streamingBlocks: StreamingBlock[];
  toolUses: ToolUseInfo[];
  toolResults: ToolResultInfo[];
  streamingToolOutput: string;
  statusText: string | undefined;
  pendingPermission: PermissionRequestEvent | null;
  permissionResolved: 'allow' | 'deny' | null;
  startedAt: number;
  completedAt: number | null;
  error: string | null;
  errorCode: string | null;
  errorParams: Record<string, string | number> | null;
  /** Final message content built at stream completion for ChatView to consume */
  finalMessageContent: string | null;
  /** Whether the stream was terminated by the user (e.g. clicking Stop) rather than an error */
  isUserStopped?: boolean;
  /** Whether a queued user message intentionally steered this stream at a safe boundary. */
  isSteered?: boolean;
  /** Pending AskUserQuestion questions awaiting user response */
  pendingQuestions: PendingUserQuestion[];
  lastUsage?: TokenUsage | null;
}

export interface FilesystemSubscriptionParams {
  kind: 'file' | 'directory';
  path: string;
  baseDir?: string;
}

export type FilesystemRuntimeWebSocketEvent =
  | { type: 'resource.subscribed'; subscriptionId: string }
  | { type: 'resource.event'; subscriptionId: string; event: 'changed' }
  | { type: 'resource.error'; subscriptionId: string; error: string };

export type CronRuntimeWebSocketEvent =
  | { type: 'cron.task.changed'; payload: CronTask }
  | { type: 'cron.execution.changed'; payload: CronExecution };

export interface SkillSelection {
  skillName: string;
  skillSourceId: string;
}

export type SendMessageFn<Result = Promise<boolean>> = (
  content: string, files?: FileAttachment[], userPromptAppend?: string,
  displayOverride?: string, skill?: SkillSelection, queueItemId?: string,
) => Result;

export interface EditableDraft {
  sessionId: string;
  content: string;
  files?: FileAttachment[];
  skillName?: string;
  consume: () => void;
}

export interface QueuedMessage {
  id: string;
  sessionId: string;
  content: string;
  files?: FileAttachment[];
  badgeAppend?: string;
  /** JSON string of MessageContentBlock[] for structured content */
  blocksJson?: string;
  skillName?: string;
  skillSourceId?: string;
  /** Set when the user chooses this item as the next steering message. */
  steerOrder?: number;
  /** True once a /steer request was attempted; withdrawal must revoke any persisted pending row. */
  steerRequested?: boolean;
  createdAt: number;
}

export interface StreamEvent {
  type: 'snapshot-updated' | 'phase-changed' | 'permission-request' | 'user-question' | 'completed';
  sessionId: string;
  snapshot: SessionStreamSnapshot;
}

export type StreamEventListener = (event: StreamEvent) => void;

export interface AgentStreamOptions {
  prompt: string;
  sessionId: string;
  /** Durable generation identity allocated by the server before the Agent starts. */
  generationId?: string;
  sdkSessionId?: string; // SDK session ID for resuming conversations
  model?: string;
  /** Stable provider-catalog entry identity; model remains the LLM wire value. */
  modelSelectionId?: string;
  appendSystemPrompt?: string;
  workingDirectory?: string;
  mcpServers?: Record<string, MCPServerConfig>;
  abortController?: AbortController;
  permissionMode?: string;
  files?: FileAttachment[];
  imageAgentMode?: boolean;
  toolTimeoutSeconds?: number;
  provider?: ApiProvider;
  /** Explicit provider ID — passed to resolveForAgentRuntime */
  providerId?: string;
  /** Session's stored provider ID — passed to resolveForAgentRuntime */
  sessionProviderId?: string;
  onRuntimeStatusChange?: (status: string) => void;
  /** Invoked while the SDK generator is paused at an interrupt-safe boundary. */
  onSafeBoundary?: (boundary: 'thinking_delta' | 'tool_results_complete' | 'assistant_complete') => boolean;
  /** Per-session bypass: when true, skip all permission checks for this session */
  bypassPermissions?: boolean;
  /** Dynamic getter — re-reads profile from DB on each tool call so mid-stream changes take effect immediately */
  getPermissionProfile?: () => 'default' | 'relaxed' | 'full_access';
  /** Thinking configuration for the query */
  thinking?: { type: 'adaptive' } | { type: 'enabled'; budgetTokens?: number } | { type: 'disabled' };
  /** Effort level for the query */
  effort?: 'low' | 'medium' | 'high' | 'max';
  /** Output format for structured responses */
  outputFormat?: { type: 'json_schema'; schema: Record<string, unknown> };
  /** Explicit Subagent definitions for delegated tasks. */
  subAgents?: Record<string, {
    description: string;
    prompt?: string;
    allowedTools?: string[];
    disallowedTools?: string[];
    availableSkills?: string[];
    maxTurns?: number;
  }>;
  /** Agent ID — triggers agent-specific systemPrompt, tools, permissionMode, maxTurns */
  agentId?: string;
  /** Frozen expert config resolved at request admission for this outbound call. */
  frozenAgentConfig?: import('../lib/agent-client/resolve-config').PersistedAgentRuntimeConfig;
  /** Enable file checkpointing for rewind support */
  enableFileCheckpointing?: boolean;
  /** When true, this is an auto-trigger turn (invisible to user) — skip rewind point emission */
  autoTrigger?: boolean;
  /** Trusted Cron handoff identity for a run executing inside its owning session. */
  cronOrigin?: { executionId: string; taskId: string };
  /** Internal continuation reminder (SDK continueQuery): never submitted as a user prompt. */
  continuationReminder?: string;
  /** Enable generative UI widget guidelines MCP server (default: true) */
  generativeUI?: boolean;
}

// ==========================================
// CLI Tools Types
// ==========================================

export type CliToolStatus = 'not_installed' | 'installed' | 'needs_auth' | 'ready';
export type CliToolCategory = 'media' | 'data' | 'search' | 'download' | 'document' | 'productivity';
export type InstallMethod = 'brew' | 'npm' | 'pipx' | 'cargo';

export type CliToolPlatform = 'darwin' | 'linux' | 'win32';

export interface CliToolInstallMethod {
  method: InstallMethod;
  command: string;
  platforms: CliToolPlatform[];
}

export interface CliToolExamplePrompt {
  label: string;
  promptZh: string;
  promptEn: string;
}

export interface CliToolDefinition {
  id: string;
  name: string;
  binNames: string[];
  summaryZh: string;
  summaryEn: string;
  categories: CliToolCategory[];
  installMethods: CliToolInstallMethod[];
  setupType: 'simple' | 'needs_auth';
  detailIntro: { zh: string; en: string };
  useCases: { zh: string[]; en: string[] };
  guideSteps: { zh: string[]; en: string[] };
  examplePrompts: CliToolExamplePrompt[];
  homepage?: string;
  repoUrl?: string;
  officialDocsUrl?: string;
}

export interface CliToolRuntimeInfo {
  id: string;
  status: CliToolStatus;
  version: string | null;
  binPath: string | null;
}

// ==========================================
// Cron Task Types
// ==========================================

export interface CronTask {
  id: string;
  name?: string;
  cron: string;
  prompt: string;
  createdAt: number;
  lastFiredAt?: number;
  agentId?: string;
  model?: string;
  modelSelectionId?: string;
  providerId?: string;
  enabled?: boolean;
  validationError?: string | null;
  nextRunAt?: number | null;
  /** Trusted owning chat session when the task runs in its original session; null/absent = legacy independent mode. */
  ownerSessionId?: string | null;
  ownerCreatedGenerationId?: string | null;
  ownerAccountId?: string | null;
  ownerWorkspace?: string | null;
  ownerPauseReason?: string | null;
  lastEnqueuedFireAt?: number | null;
  oneShot?: boolean;
}

export type CronExecutionStatus =
  | 'pending' | 'running' | 'succeeded' | 'failed'
  | 'skipped' | 'interrupted' | 'timeout';

export interface CronExecution {
  id: string;
  cron_task_id: string;
  name?: string | null;
  session_id: string | null;
  prompt: string;
  status: CronExecutionStatus;
  output: string | null;
  error: string | null;
  skip_reason: string | null;
  started_at: string;
  completed_at: string | null;
  read_at?: string | null;
  scheduled_fire_time: number | null;
  window_state?: string | null;
  window_start_at?: number | null;
  window_end_at?: number | null;
  coalesced_count?: number;
  claim_epoch?: number;
  generation_id?: string | null;
  handoff_confirmed_at?: number | null;
  message_receipt?: string | null;
  input_client_message_id?: string | null;
  archived?: number;
}

export type CreateCronTaskParams = Omit<CronTask, 'id' | 'createdAt'>;

// ==========================================
// WeChat Bridge Types
// ==========================================

export interface WeixinAccount {
  accountId: string;
  userId: string;
  baseUrl: string;
  cdnBaseUrl: string;
  token: string;
  name: string;
  enabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WeixinContextTokenRecord {
  accountId: string;
  peerUserId: string;
  contextToken: string;
  updatedAt: string;
}

export interface InputDraft {
  session_id: string;
  draft_text: string;
  updated_at: string;
}
