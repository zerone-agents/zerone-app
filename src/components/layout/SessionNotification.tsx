'use client';

import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { ArrowRight, WarningCircle, ChatCircleDots } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { NotificationItem } from '@/hooks/useSessionNotifications';

interface SessionNotificationProps {
  notification: NotificationItem | null;
  onNavigate: (sessionId: string) => void;
  onDismissed: () => void;
}

export function SessionNotification({ notification, onNavigate }: SessionNotificationProps) {
  const [visible, setVisible] = useState(false);
  const prevIdRef = useRef<string | null>(null);
  const { t } = useTranslation();

  useEffect(() => {
    if (!notification) {
      prevIdRef.current = null;
      return;
    }

    if (prevIdRef.current === notification.id) return;
    prevIdRef.current = notification.id;

    const raf = requestAnimationFrame(() => {
      setVisible(true);
    });

    return () => cancelAnimationFrame(raf);
  }, [notification]);

  useEffect(() => {
    if (!notification && visible) {
      const raf = requestAnimationFrame(() => {
        setVisible(false);
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [notification, visible]);

  if (!notification) return null;

  const isPermission = notification.type === 'permission';
  const Icon = isPermission ? WarningCircle : ChatCircleDots;
  const typeLabel = isPermission ? t('notification.permissionRequest') : t('notification.userQuestion');

  const handleNavigate = () => {
    setVisible(false);
    onNavigate(notification.sessionId);
  };

  return (
    <div
      className={cn(
        'fixed top-0 left-1/2 -translate-x-1/2 z-[90] max-w-md w-full px-4 pt-2',
        'transition-all duration-300 ease-out',
        visible ? 'translate-y-0 opacity-100' : '-translate-y-full opacity-0',
      )}
    >
      <div
        className={cn(
          'flex items-center gap-2 rounded-lg border px-3 py-2 shadow-lg backdrop-blur-sm text-sm',
          isPermission
            ? 'border-l-2 border-l-status-warning border-status-warning/30 bg-status-warning-muted/90 text-status-warning-foreground'
            : 'border-l-2 border-l-status-info border-status-info/30 bg-status-info-muted/90 text-status-info-foreground',
        )}
      >
        <Icon size={16} className="shrink-0" />
        <span className="flex-1 min-w-0 truncate">
          {typeLabel} · {notification.sessionTitle}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs shrink-0 gap-1"
          onClick={handleNavigate}
        >
          {t('notification.goToSession')} <ArrowRight size={12} />
        </Button>
      </div>
    </div>
  );
}
