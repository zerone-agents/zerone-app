import { Brain, File, Globe, Terminal } from '@/components/ui/icon';
import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import type { TranslationKey } from '@/i18n';
import { canOpenWorkspaceMemory, openWorkspaceMemory } from '@/lib/workspace/memory';
import type { WorkspaceTabKind } from '@/lib/workspace/types';

export type WorkspaceEntryKey = WorkspaceTabKind | 'memory';

export interface WorkspaceTabEntry {
  key: WorkspaceEntryKey;
  label: TranslationKey;
  description: TranslationKey;
  icon: typeof File;
  onSelect: () => void;
}

interface WorkspaceTabEntryOptions {
  controller: RightWorkspaceController;
  sessionId: string;
  workingDirectory: string;
  terminalAvailable: boolean;
}

/** One source of truth for launcher cards and the `+` menu. */
export function buildWorkspaceTabEntries({
  controller,
  sessionId,
  workingDirectory,
  terminalAvailable,
}: WorkspaceTabEntryOptions): WorkspaceTabEntry[] {
  const entries: WorkspaceTabEntry[] = [
    {
      key: 'file',
      label: 'workspace.files',
      description: 'workspace.filesDescription',
      icon: File,
      onSelect: () => controller.createTab('file'),
    },
    {
      key: 'browser',
      label: 'workspace.browser',
      description: 'workspace.browserDescription',
      icon: Globe,
      onSelect: () => controller.createTab('browser'),
    },
  ];
  if (canOpenWorkspaceMemory(workingDirectory)) {
    entries.push({
      key: 'memory',
      label: 'workspace.memory',
      description: 'workspace.memoryDescription',
      icon: Brain,
      onSelect: () => { void openWorkspaceMemory(controller, sessionId, workingDirectory); },
    });
  }
  if (terminalAvailable) {
    entries.push({
      key: 'terminal',
      label: 'workspace.terminal',
      description: 'workspace.terminalDescription',
      icon: Terminal,
      onSelect: () => controller.createTab('terminal'),
    });
  }
  return entries;
}