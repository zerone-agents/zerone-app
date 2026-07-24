"use client";

import { useEffect, useState } from 'react';

interface AuditEvent {
  id: string;
  recordId: string | null;
  scope: string;
  operation: string;
  actor: string;
  beforeContent: string | null;
  afterContent: string | null;
  createdAt: string;
}

export function MemoryAuditList() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void (async () => {
    try {
      const response = await fetch('/api/memory/audit');
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Failed to load audit events');
      setEvents(body.events);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  })(); }, []);
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!events.length) return <p className="text-sm text-muted-foreground italic py-8">暂无审计记录</p>;
  return <div className="space-y-2 overflow-auto">{events.map((event) => <div className="rounded-md border p-3 text-sm" key={event.id}>
    <p><span className="font-medium">{event.operation}</span> · {event.scope} · {event.actor} · {event.createdAt}</p>
    {event.beforeContent !== event.afterContent && <><p className="text-muted-foreground whitespace-pre-wrap">之前：{event.beforeContent ?? '—'}</p><p className="whitespace-pre-wrap">之后：{event.afterContent ?? '—'}</p></>}
  </div>)}</div>;
}
