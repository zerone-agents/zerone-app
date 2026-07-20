/**
 * Feishu channel internal types and constants.
 */

export interface FeishuConfig {
  appId: string;
  appSecret: string;
  /** SDK domain: 'feishu' | 'lark' or a custom base URL. */
  domain: string;
  /** Allowed user IDs (open_id). ['*'] means all users. */
  allowFrom: string[];
  /** Allowed group chat IDs. */
  groupAllowFrom: string[];
  /** DM policy: open / pairing / allowlist / disabled */
  dmPolicy: 'open' | 'pairing' | 'allowlist' | 'disabled';
  /** Group policy: open / allowlist / disabled */
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  /** Whether to require @mention in group chats */
  requireMention: boolean;
  /** Whether to use per-thread sessions */
  threadSession: boolean;
  /** Card streaming config (always enabled) */
  cardStreamConfig: CardStreamConfig;
}

export interface CardStreamConfig {
  /** Throttle interval for stream updates (ms) */
  throttleMs: number;
  /** Footer display options (status line and elapsed time) */
  footer?: {
    status: boolean;
    elapsed: boolean;
  };
}

export interface FeishuBotInfo {
  appId: string;
  botName: string;
  openId: string;
}

/** Feishu message item from list/search API */
export interface FeishuMessageItem {
  messageId: string;
  rootId?: string;
  parentId?: string;
  msgType: string;
  createTime: string;
  updateTime?: string;
  content: string;
  sender: {
    id: string;
    idType: string;
    senderType: string;
    tenantKey?: string;
  };
}

/** Result from readMessages / searchMessages */
export interface MessageListResult {
  items: FeishuMessageItem[];
  hasMore: boolean;
  pageToken?: string;
}

export interface CardKitCardApi {
  create(req: { data: { type: string; data: string } }): Promise<{ data?: { card_id?: string } }>;
  streamContent(req: { path: { card_id: string }; data: { content: string; sequence: number } }): Promise<void>;
  setStreamingMode(req: { path: { card_id: string }; data: { streaming_mode: boolean; sequence: number } }): Promise<void>;
  update(req: { path: { card_id: string }; data: { type: string; data: string; sequence: number } }): Promise<void>;
}

export interface CardElement {
  tag: string;
  content?: string;
  text_size?: string;
  element_id?: string;
}

export interface RawMessageItem {
  message_id?: string;
  root_id?: string;
  parent_id?: string;
  msg_type?: string;
  create_time?: string;
  update_time?: string;
  body?: { content?: string };
  sender?: {
    id?: string;
    id_type?: string;
    sender_type?: string;
    tenant_key?: string;
  };
}

export interface InboundEventData {
  event?: InboundEventData;
  message?: {
    chat_id?: string;
    message_id?: string;
    message_type?: string;
    content?: string;
    root_id?: string;
    create_time?: string;
  };
  sender?: {
    sender_id?: { open_id?: string };
  };
}

export interface CardActionEvent {
  action?: { value?: Record<string, string> };
  context?: { open_chat_id?: string; open_message_id?: string };
  operator?: { open_id?: string };
  open_message_id?: string;
  open_id?: string;
}

export interface WsEventData {
  headers: Array<{ key: string; value: string }>;
  [key: string]: unknown;
}
