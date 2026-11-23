"use client";

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Archive, ArrowClockwise, Eye, Info, PencilSimple, SpinnerGap, Trash } from '@/components/ui/icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { MarkdownContent } from '@/components/ui/markdown-content';
import { useMemoryRecords, type MemoryRecordView } from '@/hooks/useMemoryRecords';
import { useMemoryFootprintsUnread } from '@/hooks/useMemoryFootprintsUnread';
import { useTranslation } from '@/hooks/useTranslation';
import { MEMORY_IMPORTANCE_VALUES, memoryImportanceLevel, normalizeMemoryImportance, type MemoryImportance } from '@/lib/memory/importance';
import { parseDBDate } from '@/lib/utils';
import { MemoryAuditList } from './MemoryAuditList';
import { shouldShowMemoryInitialLoader } from './memory-list-state';

const MEMORY_STATUS_KEYS = {
  active: 'memory.status.active',
  archived: 'memory.status.archived',
  deleted: 'memory.status.deleted',
} as const;

type MemoryScope = 'global' | 'user' | 'workspace';

function ImportanceHelp() {
  const { t } = useTranslation();
  return <Tooltip>
    <TooltipTrigger asChild>
      <button type="button" className="inline-flex size-8 items-center justify-center text-muted-foreground" aria-label={t('memory.importanceHelpLabel')}>
        <Info size={20} weight="bold" />
      </button>
    </TooltipTrigger>
    <TooltipContent side="right" className="max-w-64 text-xs">
      {t('memory.importanceHelp')}
    </TooltipContent>
  </Tooltip>;
}

function ImportanceSelect({ value, onChange }: { value: number; onChange: (value: MemoryImportance) => void }) {
  const { t } = useTranslation();
  return <Select value={String(normalizeMemoryImportance(value))} onValueChange={(next) => onChange(Number(next) as MemoryImportance)}>
    <SelectTrigger className="w-32" aria-label={t('memory.importanceLabel')}>
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      {MEMORY_IMPORTANCE_VALUES.map((importance) => <SelectItem key={importance} value={String(importance)}>
        {t(`memory.importance.${memoryImportanceLevel(importance)}`)}
      </SelectItem>)}
    </SelectContent>
  </Select>;
}

function MemoryActionButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <Tooltip>
    <TooltipTrigger asChild>
      <Button variant="ghost" size="icon-sm" className="h-8 w-8" aria-label={label} disabled={disabled} onClick={onClick}>{children}</Button>
    </TooltipTrigger>
    <TooltipContent side="top" className="text-xs">{label}</TooltipContent>
  </Tooltip>;
}

function TruncatedMemoryContent({ content }: { content: string }) {
  const contentRef = useRef<HTMLParagraphElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  const measureOverflow = () => {
    const element = contentRef.current;
    setIsTruncated(!!element && element.scrollWidth > element.clientWidth);
  };

  return <Tooltip>
    <TooltipTrigger asChild>
      <p ref={contentRef} className="truncate text-sm" onMouseEnter={measureOverflow}>{content}</p>
    </TooltipTrigger>
    {isTruncated && <TooltipContent side="top" className="max-w-md whitespace-pre-wrap text-xs">{content}</TooltipContent>}
  </Tooltip>;
}

function RecordList({ scope, workingDirectory }: { scope: MemoryScope; workingDirectory?: string }) {
  const { locale, t } = useTranslation();
  const { records, loading, saving, error, load, create, update, setStatus, remove, purge } = useMemoryRecords(scope, workingDirectory);
  const [newContent, setNewContent] = useState('');
  const [newImportance, setNewImportance] = useState<MemoryImportance>(50);
  const [editing, setEditing] = useState<MemoryRecordView | null>(null);

  useEffect(() => { void load(); }, [load]);

  const saveNew = async () => {
    if (!newContent.trim()) return;
    const result = await create(newContent, newImportance);
    if (result) { setNewContent(''); setNewImportance(50); }
  };

  return <div className="h-full min-h-0 space-y-3 overflow-auto pr-1">
    <div className="rounded-md border p-3 space-y-2">
      <Textarea className="h-[20rem] min-h-[20rem] field-sizing-fixed resize-y overflow-auto" value={newContent} onChange={(event) => setNewContent(event.target.value)} placeholder={t('memory.newPlaceholder')} />
      <div className="flex gap-2 items-center">
        <ImportanceSelect value={newImportance} onChange={setNewImportance} />
        <ImportanceHelp />
        <Button size="sm" disabled={saving || !newContent.trim()} onClick={() => void saveNew()}>{t('memory.add')}</Button>
      </div>
    </div>
    {shouldShowMemoryInitialLoader(loading, records.length) && <div className="flex justify-center py-8"><SpinnerGap className="animate-spin" /></div>}
    {!loading && records.length === 0 && <p className="text-sm text-muted-foreground italic py-8">{t('memory.empty')}</p>}
    {records.map((record) => <div key={record.id} className="rounded-md border p-3">
      {editing?.id === record.id && record.status !== 'deleted' ? <div className="space-y-2">
        <Textarea className="h-[20rem] min-h-[20rem] field-sizing-fixed resize-y overflow-auto" value={editing.content} onChange={(event) => setEditing({ ...editing, content: event.target.value })} />
        <div className="flex items-center gap-2">
          <ImportanceSelect value={editing.importance} onChange={(importance) => setEditing({ ...editing, importance })} />
          <ImportanceHelp />
          <Button size="sm" disabled={saving} onClick={async () => { const result = await update(record.id, record.revision, editing.content, editing.importance); if (result) setEditing(null); }}>{t('memory.save')}</Button>
          <Button variant="ghost" size="sm" onClick={() => setEditing(null)}>{t('memory.cancel')}</Button>
        </div>
      </div> : <>
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <TruncatedMemoryContent content={record.content} />
            <p className="text-xs text-muted-foreground">
              {t(`memory.importance.${memoryImportanceLevel(record.importance)}`)} · {t(MEMORY_STATUS_KEYS[record.status])} · {t('memory.updatedAt', {
                date: new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'medium' }).format(parseDBDate(record.updatedAt)),
              })}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {record.status !== 'deleted' && <MemoryActionButton label={t('memory.edit')} onClick={() => setEditing(record)}><PencilSimple size={16} /></MemoryActionButton>}
            {record.status === 'active' && <MemoryActionButton label={t('memory.archive')} disabled={saving} onClick={() => void setStatus(record.id, record.revision, 'archived')}><Archive size={16} /></MemoryActionButton>}
            {record.status === 'archived' && <MemoryActionButton label={t('memory.restore')} disabled={saving} onClick={() => void setStatus(record.id, record.revision, 'active')}><ArrowClockwise size={16} /></MemoryActionButton>}
            {record.status !== 'deleted' && <MemoryActionButton label={t('memory.delete')} disabled={saving} onClick={() => void remove(record.id, record.revision)}><Trash size={16} /></MemoryActionButton>}
            {record.status === 'deleted' && <MemoryActionButton label={t('memory.purge')} disabled={saving} onClick={() => void purge(record.id, record.revision)}><Trash size={16} /></MemoryActionButton>}
          </div>
        </div>
      </>}
    </div>)}
    {error && <p className="text-xs text-destructive">{error}</p>}
  </div>;
}

function MemoryProjectionView({ scope, workingDirectory }: { scope: MemoryScope; workingDirectory?: string }) {
  const { locale } = useTranslation();
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (scope === 'workspace' && !workingDirectory) {
      setContent('');
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const workspace = scope === 'workspace' ? `&workingDirectory=${encodeURIComponent(workingDirectory!)}` : '';
        const response = await fetch(`/api/memory/projection?scope=${scope}&locale=${locale}${workspace}`, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? 'Failed to load memory projection');
        setContent(body.content ?? '');
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [scope, workingDirectory, locale]);

  if (loading) return <div className="flex justify-center py-8"><SpinnerGap className="animate-spin" /></div>;
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!content) return <p className="text-sm text-muted-foreground italic py-8">暂无记忆</p>;
  return <div className="h-full overflow-auto rounded-md border px-4 py-3">
    <MarkdownContent variant="full">{content}</MarkdownContent>
  </div>;
}

function MemoryScopePanel({ scope, workingDirectory, editing }: { scope: MemoryScope; workingDirectory?: string; editing: boolean }) {
  return <div className="h-full min-h-0">
    {editing
      ? <RecordList scope={scope} workingDirectory={workingDirectory} />
      : <MemoryProjectionView scope={scope} workingDirectory={workingDirectory} />}
  </div>;
}

export function WorkspaceMemoryEditor({ workingDirectory }: { workingDirectory: string }) {
  return <div className="h-full p-3"><RecordList scope="workspace" workingDirectory={workingDirectory} /></div>;
}

function MemoryPageContentInner({
  requestedScope,
  requestedWorkspace,
}: {
  requestedScope: string | null;
  requestedWorkspace: string;
}) {
  const { t } = useTranslation();
  const { hasUnread: hasUnreadMemoryFootprints } = useMemoryFootprintsUnread();
  const [workspaceDirectory, setWorkspaceDirectory] = useState(requestedWorkspace);
  const [activeTab, setActiveTab] = useState(requestedScope === 'workspace' ? 'workspace' : 'global');
  const [editing, setEditing] = useState(false);
  const [workspaces, setWorkspaces] = useState<Array<{ id: string; canonicalPath: string }>>([]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/memory/workspaces');
        const body = await response.json();
        if (response.ok) setWorkspaces(body.workspaces ?? []);
      } catch { /* The editor remains usable for the selected workspace. */ }
    })();
  }, []);

  const handleTabChange = (value: string) => {
    setActiveTab(value);
    setEditing(false);
  };
  useEffect(() => {
    if (activeTab !== 'audit') return;
    void fetch('/api/memory/audit', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ read: true }),
    }).then((response) => {
      if (response.ok) window.dispatchEvent(new Event('memory-footprints-changed'));
    }).catch(() => { /* The footprint list remains available if acknowledgement fails. */ });
  }, [activeTab]);
  const canEdit = activeTab !== 'audit' && (activeTab !== 'workspace' || !!workspaceDirectory);

  return <div className="flex h-full flex-col">
    <div className="mb-4 flex items-center justify-between">
      <div>
        <h3 className="text-lg font-semibold">{t('memory.title')}</h3>
        <p className="mt-0.5 text-sm text-muted-foreground">{t('memory.subtitle')}</p>
      </div>
    </div>
    <Tabs value={activeTab} onValueChange={handleTabChange} className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center justify-between gap-3">
        <TabsList><TabsTrigger value="global">{t('memory.tab.global')}</TabsTrigger><TabsTrigger value="user">{t('memory.tab.user')}</TabsTrigger><TabsTrigger value="workspace">{t('memory.tab.workspace')}</TabsTrigger><TabsTrigger value="audit" className="gap-1.5">{t('memory.tab.audit')}{hasUnreadMemoryFootprints && <span className="h-2 w-2 rounded-full bg-status-warning" aria-label={t('memory.footprints.unread')} />}</TabsTrigger></TabsList>
        {canEdit && <Button variant="ghost" size="sm" onClick={() => setEditing((current) => !current)}>
          {editing ? <Eye size={16} /> : <PencilSimple size={16} />}
          {editing ? t('memory.viewProjection') : t('memory.editMemory')}
        </Button>}
      </div>
      <TabsContent value="global" className="mt-3 flex-1 min-h-0"><MemoryScopePanel scope="global" editing={editing} /></TabsContent>
      <TabsContent value="user" className="mt-3 flex-1 min-h-0"><MemoryScopePanel scope="user" editing={editing} /></TabsContent>
      <TabsContent value="workspace" className="mt-3 flex flex-1 min-h-0 flex-col gap-3">
        <Select value={workspaceDirectory || undefined} onValueChange={(value) => { setWorkspaceDirectory(value); setEditing(false); }}>
          <SelectTrigger className="w-full"><SelectValue placeholder={t('memory.workspace.select')} /></SelectTrigger>
          <SelectContent>
            {workspaces.map((workspace) => <SelectItem key={workspace.id} value={workspace.canonicalPath}>{workspace.canonicalPath}</SelectItem>)}
          </SelectContent>
        </Select>
        {!workspaceDirectory && <p className="text-sm text-muted-foreground">{t('memory.workspace.selectExisting')}</p>}
        {workspaceDirectory && <div className="min-h-0 flex-1"><MemoryScopePanel key={workspaceDirectory} scope="workspace" workingDirectory={workspaceDirectory} editing={editing} /></div>}
      </TabsContent>
      <TabsContent value="audit" className="mt-3 flex-1 min-h-0"><MemoryAuditList /></TabsContent>
    </Tabs>
  </div>;
}

export function MemoryPageContent() {
  const searchParams = useSearchParams();
  const requestedScope = searchParams.get('scope');
  const requestedWorkspace = searchParams.get('workingDirectory') ?? '';
  return <MemoryPageContentInner
    key={`${requestedScope ?? ''}:${requestedWorkspace}`}
    requestedScope={requestedScope}
    requestedWorkspace={requestedWorkspace}
  />;
}
