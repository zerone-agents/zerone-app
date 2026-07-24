"use client";

import { useCallback, useState } from 'react';

export interface MemoryRecordView {
  id: string;
  scope: 'global' | 'user' | 'workspace';
  content: string;
  importance: number;
  status: 'active' | 'archived' | 'deleted';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export function useMemoryRecords(scope: 'global' | 'user' | 'workspace', workingDirectory?: string) {
  const [records, setRecords] = useState<MemoryRecordView[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const workspace = scope === 'workspace' && workingDirectory ? `&workingDirectory=${encodeURIComponent(workingDirectory)}` : '';
      if (scope === 'workspace' && !workingDirectory) { setRecords([]); return; }
      const response = await fetch(`/api/memory/records?scope=${scope}&status=all${workspace}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Failed to load memory records');
      setRecords(body.records);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setLoading(false); }
  }, [scope, workingDirectory]);

  const mutate = useCallback(async (method: 'POST' | 'PATCH' | 'DELETE', body: Record<string, unknown>) => {
    setSaving(true); setError(null);
    try {
      const response = await fetch('/api/memory/records', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) {
        const conflict = response.status === 409 && result.current ? `冲突：该记录已更新（当前 revision ${result.current.revision}）` : result.error;
        throw new Error(conflict ?? 'Memory mutation failed');
      }
      await load();
      window.dispatchEvent(new Event('memory-footprints-changed'));
      return result;
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return null; }
    finally { setSaving(false); }
  }, [load]);

  return {
    records, loading, saving, error, load,
    create: (content: string, importance = 50) => mutate('POST', { scope, content, importance, workingDirectory }),
    update: (id: string, expectedRevision: number, content: string, importance: number) => mutate('PATCH', { id, expectedRevision, content, importance }),
    setStatus: (id: string, expectedRevision: number, status: 'active' | 'archived') => mutate('PATCH', { id, expectedRevision, status }),
    remove: (id: string, expectedRevision: number) => mutate('DELETE', { id, expectedRevision }),
    purge: (id: string, expectedRevision: number) => mutate('DELETE', { id, expectedRevision, purge: true }),
  };
}
