"use client";

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SpinnerGap } from '@/components/ui/icon';
import { useMemoryRecords, type MemoryRecordView } from '@/hooks/useMemoryRecords';
import { MemoryAuditList } from './MemoryAuditList';

function RecordList({ scope, workingDirectory }: { scope: 'global' | 'user' | 'workspace'; workingDirectory?: string }) {
  const { records, loading, saving, error, load, create, update, setStatus, remove, purge } = useMemoryRecords(scope, workingDirectory);
  const [newContent, setNewContent] = useState('');
  const [newImportance, setNewImportance] = useState('50');
  const [editing, setEditing] = useState<MemoryRecordView | null>(null);

  useEffect(() => { void load(); }, [load]);

  const saveNew = async () => {
    if (!newContent.trim()) return;
    const result = await create(newContent, Number(newImportance));
    if (result) { setNewContent(''); setNewImportance('50'); }
  };

  return <div className="space-y-3 overflow-auto pr-1">
    <div className="rounded-md border p-3 space-y-2">
      <Textarea value={newContent} onChange={(event) => setNewContent(event.target.value)} placeholder="新增一条独立记忆" />
      <div className="flex gap-2 items-center">
        <Input className="w-24" type="number" min="0" max="100" value={newImportance} onChange={(event) => setNewImportance(event.target.value)} aria-label="Importance" />
        <Button size="sm" disabled={saving || !newContent.trim()} onClick={() => void saveNew()}>新增</Button>
      </div>
    </div>
    {loading && <div className="flex justify-center py-8"><SpinnerGap className="animate-spin" /></div>}
    {!loading && records.length === 0 && <p className="text-sm text-muted-foreground italic py-8">暂无记忆</p>}
    {records.map((record) => <div key={record.id} className="rounded-md border p-3 space-y-2">
      {editing?.id === record.id && record.status !== 'deleted' ? <>
        <Textarea value={editing.content} onChange={(event) => setEditing({ ...editing, content: event.target.value })} />
        <Input className="w-24" type="number" min="0" max="100" value={editing.importance} onChange={(event) => setEditing({ ...editing, importance: Number(event.target.value) })} aria-label="Importance" />
        <div className="flex gap-2"><Button size="sm" disabled={saving} onClick={async () => { const result = await update(record.id, record.revision, editing.content, editing.importance); if (result) setEditing(null); }}>保存</Button><Button variant="ghost" size="sm" onClick={() => setEditing(null)}>取消</Button></div>
      </> : <>
        <p className="text-sm whitespace-pre-wrap">{record.content}</p>
        <p className="text-xs text-muted-foreground">重要度 {record.importance} · revision {record.revision} · {record.status}</p>
        <div className="flex flex-wrap gap-2">
          {record.status !== 'deleted' && <Button variant="ghost" size="sm" onClick={() => setEditing(record)}>编辑</Button>}
          {record.status === 'active' && <Button variant="ghost" size="sm" disabled={saving} onClick={() => void setStatus(record.id, record.revision, 'archived')}>归档</Button>}
          {record.status === 'archived' && <Button variant="ghost" size="sm" disabled={saving} onClick={() => void setStatus(record.id, record.revision, 'active')}>恢复</Button>}
          {record.status !== 'deleted' && <Button variant="ghost" size="sm" disabled={saving} onClick={() => void remove(record.id, record.revision)}>删除</Button>}
          {record.status === 'deleted' && <Button variant="ghost" size="sm" disabled={saving} onClick={() => void purge(record.id, record.revision)}>清除内容</Button>}
        </div>
      </>}
    </div>)}
    {error && <p className="text-xs text-destructive">{error}</p>}
  </div>;
}

export function MemoryPageContent() {
  const [workspaceDirectory, setWorkspaceDirectory] = useState('');
  return <div className="flex flex-col h-full gap-4">
    <div><h1 className="text-2xl font-semibold tracking-tight">记忆</h1><p className="text-sm text-muted-foreground mt-1">结构化的长期记忆记录</p></div>
    <Tabs defaultValue="global" className="flex flex-col flex-1 min-h-0">
      <TabsList><TabsTrigger value="global">全局记忆</TabsTrigger><TabsTrigger value="user">用户画像</TabsTrigger><TabsTrigger value="workspace">工作区记忆</TabsTrigger><TabsTrigger value="audit">审计记录</TabsTrigger></TabsList>
      <TabsContent value="global" className="mt-3 flex-1 min-h-0"><RecordList scope="global" /></TabsContent>
      <TabsContent value="user" className="mt-3 flex-1 min-h-0"><RecordList scope="user" /></TabsContent>
      <TabsContent value="workspace" className="mt-3 flex-1 min-h-0 space-y-3"><Input value={workspaceDirectory} onChange={(event) => setWorkspaceDirectory(event.target.value)} placeholder="工作区绝对路径" /><RecordList scope="workspace" workingDirectory={workspaceDirectory} /></TabsContent>
      <TabsContent value="audit" className="mt-3 flex-1 min-h-0"><MemoryAuditList /></TabsContent>
    </Tabs>
  </div>;
}
