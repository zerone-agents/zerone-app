export interface SyncMessagePayload {
  id: string;
  role: string;
  content: string;
  created_at: string;
  hidden: boolean | null;
  token_usage: string | null;
  feedback: string | null;
}

export interface SyncSessionPayload {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  model: string;
  model_selection_id: string;
  system_prompt: string;
  status: string;
  mode: string;
  provider_id: string;
  agent_id: string;
  permission_profile: string;
  hidden: boolean;
  extra_directories: string;
  is_user_bound: boolean;
  messages: SyncMessagePayload[];
}

export interface SyncPushRequest {
  sessions: SyncSessionPayload[];
}

export interface SyncConflict {
  session_id: string;
  client_updated_at: string;
  server_updated_at: string;
  resolution: string;
}

export interface SyncPushResponse {
  success: boolean;
  synced_sessions: number;
  skipped_sessions: number;
  synced_messages: number;
  conflicts: SyncConflict[];
}
