import { Brain, File, GitBranch, Globe, Terminal } from '@/components/ui/icon';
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
  workingDirectory: string;
  gitAvailable: boolean;
}

/** One source of truth for launcher cards and the `+` menu. */
export function buildWorkspaceTabEntries({
  controller,
  workingDirectory,
  gitAvailable,
}: WorkspaceTabEntryOptions): WorkspaceTabEntry[] {
  const entries: WorkspaceTabEntry[] = [
    {
      key: 'file',
      label: 'workspace.files',
      description: 'workspace.filesDescription',
      icon: File,
      onSelect: () => controller.createTab('file'),
    },
  ];
  if (gitAvailable) {
    entries.push({
      key: 'diffs',
      label: 'workspace.diffs',
      description: 'workspace.diffsDescription',
      icon: GitBranch,
      onSelect: () => {
        const existing = controller.state.tabs.find(tab => tab.kind === 'diffs');
        if (existing) controller.activateTab(existing.id);
        else controller.createTab('diffs');
      },
    });
  }
  entries.push({
    key: 'browser',
    label: 'workspace.browser',
    description: 'workspace.browserDescription',
    icon: Globe,
    onSelect: () => controller.createTab('browser'),
  });
  if (canOpenWorkspaceMemory(workingDirectory)) {
    entries.push({
      key: 'memory',
      label: 'workspace.memory',
      description: 'workspace.memoryDescription',
      icon: Brain,
      onSelect: () => { void openWorkspaceMemory(controller, controller.sessionId, workingDirectory); },
    });
  }
  if (controller.terminalAvailable) {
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
