'use client';

import { useState, useEffect, useCallback } from 'react';
import { Minus, X, Square, Copy } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';

export function WindowControls() {
  const [isMaximized, setIsMaximized] = useState(false);
  const [platform] = useState(() => {
    if (typeof window === 'undefined') return '';
    return (window as unknown as { electronAPI?: { versions?: { platform?: string } } }).electronAPI?.versions?.platform || '';
  });

  useEffect(() => {
    if (platform !== 'win32') return;

    const checkMaximized = async () => {
      const maximized = await (window as unknown as { electronAPI?: { window?: { isMaximized?: () => Promise<boolean> } } }).electronAPI?.window?.isMaximized?.();
      setIsMaximized(!!maximized);
    };
    checkMaximized();

    const onResize = () => { checkMaximized(); };
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); };
  }, [platform]);

  const handleMinimize = useCallback(() => {
    (window as unknown as { electronAPI?: { window?: { minimize?: () => Promise<void> } } }).electronAPI?.window?.minimize?.();
  }, []);

  const handleMaximize = useCallback(() => {
    (window as unknown as { electronAPI?: { window?: { maximize?: () => Promise<void> } } }).electronAPI?.window?.maximize?.();
  }, []);

  const handleClose = useCallback(() => {
    (window as unknown as { electronAPI?: { window?: { close?: () => Promise<void> } } }).electronAPI?.window?.close?.();
  }, []);

  if (platform !== 'win32') return null;

  return (
    <div
      className="flex items-center shrink-0 gap-2"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={handleMinimize}
        className="text-muted-foreground hover:text-foreground hover:bg-muted/60"
      >
        <Minus size={14} />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={handleMaximize}
        className="text-muted-foreground hover:text-foreground hover:bg-muted/60"
      >
        {isMaximized ? (
          <Copy size={14} />
        ) : (
          <Square size={14} />
        )}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={handleClose}
        className="text-muted-foreground hover:text-foreground hover:bg-status-error/10"
      >
        <X size={14} />
      </Button>
    </div>
  );
}
