'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

interface LogEntry {
  name: string;
  message: string;
}

interface InstallProgressProps {
  logs: LogEntry[];
  className?: string;
}

export function InstallProgress({ logs, className }: InstallProgressProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [logs]);

  if (logs.length === 0) return null;

  return (
    <div
      ref={containerRef}
      className={cn(
        'bg-muted/50 rounded-lg p-3 h-48 overflow-y-auto font-mono text-xs',
        className
      )}
    >
      {logs.map((log, i) => (
        <div key={i} className="flex gap-2">
          <span className="text-muted-foreground">[{log.name}]</span>
          <span>{log.message}</span>
        </div>
      ))}
    </div>
  );
}