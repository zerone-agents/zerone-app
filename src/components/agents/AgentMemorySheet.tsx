'use client';

import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Eye, PencilSimple, SpinnerGap } from '@/components/ui/icon';
import { MarkdownContent } from '@/components/ui/markdown-content';
import { EditView } from '@/components/layout/panels/EditView';
import { useTheme } from '@/components/layout/ThemeProvider';
import { useAgentMemory } from '@/hooks/useAgentMemory';
import { useTranslation } from '@/hooks/useTranslation';

interface AgentMemoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  agentName: string;
}

export function AgentMemorySheet({
  open,
  onOpenChange,
  agentId,
  agentName,
}: AgentMemoryDialogProps) {
  const { t } = useTranslation();
  const { data, loading, saving, error, loadMemory, saveMemory } =
    useAgentMemory();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';

  const [activeTab, setActiveTab] = useState<'memory' | 'user'>('memory');
  const [editing, setEditing] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());
  const [loadedAgentId, setLoadedAgentId] = useState<string | null>(null);

  if (open && agentId && loadedAgentId !== agentId) {
    setLoadedAgentId(agentId);
    setEditing(false);
    setOverrides({});
    setDirtyKeys(new Set());
  }

  if (!open && loadedAgentId !== null) {
    setLoadedAgentId(null);
  }

  const currentLoadedId = loadedAgentId;
  useEffect(() => {
    if (currentLoadedId) {
      void loadMemory(currentLoadedId);
    }
  }, [currentLoadedId, loadMemory]);

  const draftMemory = dirtyKeys.has('memory') ? (overrides['memory'] ?? '') : (data?.memory ?? '');
  const draftUser = dirtyKeys.has('user') ? (overrides['user'] ?? '') : (data?.user ?? '');
  const currentDirty = dirtyKeys.has(activeTab);

  const handleDraftChange = (value: string) => {
    setOverrides(prev => ({ ...prev, [activeTab]: value }));
    setDirtyKeys(prev => new Set(prev).add(activeTab));
  };

  const handleSave = async () => {
    if (dirtyKeys.has('memory')) {
      await saveMemory(agentId, 'memory', overrides['memory'] ?? '');
      setDirtyKeys(prev => { const n = new Set(prev); n.delete('memory'); return n; });
    }
    if (dirtyKeys.has('user')) {
      await saveMemory(agentId, 'user', overrides['user'] ?? '');
      setDirtyKeys(prev => { const n = new Set(prev); n.delete('user'); return n; });
    }
    setEditing(false);
  };

  const handleTabChange = (tab: string) => {
    setActiveTab(tab as 'memory' | 'user');
    setEditing(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('agents.memory.title')} — {agentName}</DialogTitle>
          <DialogDescription>
            {t('agents.memory.subtitle').replace('{name}', agentName)}
          </DialogDescription>
        </DialogHeader>

        {loading && (
          <div className="flex items-center justify-center py-8">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        )}

        {!loading && (
          <Tabs
            value={activeTab}
            onValueChange={handleTabChange}
            className="flex flex-col"
          >
            <div className="flex items-center justify-between">
              <TabsList>
                <TabsTrigger value="memory">
                  {t('agents.memory.tab.memory')}
                </TabsTrigger>
                <TabsTrigger value="user">
                  {t('agents.memory.tab.user')}
                </TabsTrigger>
              </TabsList>

              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditing(!editing)}
                >
                  {editing ? (
                    <>
                      <Eye size={16} />
                      <span className="ml-1 text-xs">
                        {t('agents.memory.preview')}
                      </span>
                    </>
                  ) : (
                    <>
                      <PencilSimple size={16} />
                      <span className="ml-1 text-xs">
                        {t('agents.memory.edit')}
                      </span>
                    </>
                  )}
                </Button>
                {editing && (
                  <Button
                    size="sm"
                    disabled={!currentDirty || saving}
                    onClick={() => void handleSave()}
                  >
                    {saving
                      ? t('agents.memory.saving')
                      : t('agents.memory.save')}
                  </Button>
                )}
              </div>
            </div>

            <TabsContent value="memory" className="mt-3">
              {editing ? (
                <div className="h-[50vh] rounded-md border overflow-hidden">
                  <EditView
                    content={draftMemory}
                    language="markdown"
                    isDark={isDark}
                    onChange={handleDraftChange}
                    onSave={() => void handleSave()}
                  />
                </div>
              ) : (
                <div className="rounded-md border bg-muted/50 px-4 py-3 h-[50vh] overflow-auto">
                  <MarkdownContent variant="simple">
                    {draftMemory}
                  </MarkdownContent>
                </div>
              )}
            </TabsContent>

            <TabsContent value="user" className="mt-3">
              {editing ? (
                <div className="h-[50vh] rounded-md border overflow-hidden">
                  <EditView
                    content={draftUser}
                    language="markdown"
                    isDark={isDark}
                    onChange={handleDraftChange}
                    onSave={() => void handleSave()}
                  />
                </div>
              ) : (
                <div className="rounded-md border bg-muted/50 px-4 py-3 h-[50vh] overflow-auto">
                  <MarkdownContent variant="simple">
                    {draftUser}
                  </MarkdownContent>
                </div>
              )}
            </TabsContent>

            {error && (
              <div className="text-xs text-destructive mt-2">{error}</div>
            )}
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
