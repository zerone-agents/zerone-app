'use client';

import { useState, useEffect } from 'react';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Eye, PencilSimple } from '@/components/ui/icon';
import { useAgentMemory } from '@/hooks/useAgentMemory';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';

interface AgentMemorySheetProps {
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
}: AgentMemorySheetProps) {
  const { t } = useTranslation();
  const { data, loading, saving, error, loadMemory, saveMemory } =
    useAgentMemory();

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
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="sm:max-w-xl flex flex-col">
        <SheetHeader>
          <SheetTitle>{t('agents.memory.title')}</SheetTitle>
          <SheetDescription>
            {t('agents.memory.subtitle').replace('{name}', agentName)}
          </SheetDescription>
        </SheetHeader>

        <Tabs
          value={activeTab}
          onValueChange={handleTabChange}
          className="flex-1 flex flex-col mt-4"
        >
          <TabsList className="w-full">
            <TabsTrigger value="memory" className="flex-1">
              {t('agents.memory.tab.memory')}
            </TabsTrigger>
            <TabsTrigger value="user" className="flex-1">
              {t('agents.memory.tab.user')}
            </TabsTrigger>
          </TabsList>

          <div className="flex items-center justify-between mt-3 mb-2">
            <div className="flex items-center gap-1">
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
            </div>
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

          <TabsContent value="memory" className="flex-1 mt-0">
            {loading ? (
              <div className="text-sm text-muted-foreground">
                {t('agents.memory.loading')}
              </div>
            ) : editing ? (
              <textarea
                className={cn(
                  'w-full h-[60vh] font-mono text-sm rounded-md border bg-background px-3 py-2 resize-none focus:outline-none focus:ring-1 focus:ring-ring'
                )}
                value={draftMemory}
                onChange={(e) => handleDraftChange(e.target.value)}
              />
            ) : (
              <div className="whitespace-pre-wrap text-sm rounded-md border bg-muted/50 px-3 py-2 min-h-[60vh]">
                {draftMemory}
              </div>
            )}
          </TabsContent>

          <TabsContent value="user" className="flex-1 mt-0">
            {loading ? (
              <div className="text-sm text-muted-foreground">
                {t('agents.memory.loading')}
              </div>
            ) : editing ? (
              <textarea
                className={cn(
                  'w-full h-[60vh] font-mono text-sm rounded-md border bg-background px-3 py-2 resize-none focus:outline-none focus:ring-1 focus:ring-ring'
                )}
                value={draftUser}
                onChange={(e) => handleDraftChange(e.target.value)}
              />
            ) : (
              <div className="whitespace-pre-wrap text-sm rounded-md border bg-muted/50 px-3 py-2 min-h-[60vh]">
                {draftUser}
              </div>
            )}
          </TabsContent>

          {error && (
            <div className="text-xs text-destructive mt-2">{error}</div>
          )}
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
