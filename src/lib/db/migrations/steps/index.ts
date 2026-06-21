import type { MigrationStep } from '../types';
import { chatSessionsColumns } from './chat-sessions-columns';
import { messagesColumns } from './messages-columns';
import { messagesRoleCheck } from './messages-role-check';
import { tasksTable } from './tasks-table';
import { apiProviders } from './api-providers';
import { mediaTables } from './media-tables';
import { runtimeLocks } from './runtime-locks';
import { startupRecovery } from './startup-recovery';
import { presetKey } from './preset-key';
import { settingsToProvider } from './settings-to-provider';
import { bridgeTables } from './bridge-tables';
import { wechatTables } from './wechat-tables';
import { dropLegacyColumns } from './drop-legacy-columns';
import { humanizeProviderIds } from './humanize-provider-ids';
import { agentSkillsColumns } from './agent-skills-columns';
import { memoryFootprintsTable } from './memory-footprints-table';
import { memoryFootprintsSource } from './memory-footprints-source';
import { providerPresetsCache } from './provider-presets-cache';
import { scenesCache } from './scenes-cache';

export const steps: MigrationStep[] = [
  chatSessionsColumns,
  messagesColumns,
  messagesRoleCheck,
  tasksTable,
  apiProviders,
  mediaTables,
  runtimeLocks,
  startupRecovery,
  presetKey,
  providerPresetsCache,
  settingsToProvider,
  bridgeTables,
  wechatTables,
  dropLegacyColumns,
  humanizeProviderIds,
  agentSkillsColumns,
  memoryFootprintsTable,
  memoryFootprintsSource,
  scenesCache,
];
