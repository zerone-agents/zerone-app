'use client';

import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { ArrowRight, WarningCircle, ChatCircleDots, CheckCircle } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { NotificationItem } from '@/hooks/useSessionNotifications';

interface SessionNotificationProps {
  notification: NotificationItem | null;
  onNavigate: (sessionId: string) => boolean | void;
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
  const isCompleted = notification.type === 'completed';
  const Icon = isPermission ? WarningCircle : isCompleted ? CheckCircle : ChatCircleDots;
  const typeLabel = isPermission
    ? t('notification.permissionRequest')
    : isCompleted
      ? t('notification.completed')
      : t('notification.userQuestion');

  const handleNavigate = () => {
    if (onNavigate(notification.sessionId) !== false) {
      setVisible(false);
    }
  };

  return (
    <div
      className={cn(
        'fixed top-12 left-1/2 -translate-x-1/2 z-[90] max-w-md w-full px-4',
        'transition-all duration-300 ease-out',
        visible ? 'translate-y-0 opacity-100' : '-translate-y-full opacity-0',
      )}
    >
      <div
        className={cn(
          'flex items-center gap-2 rounded-lg border px-3 py-2 shadow-lg backdrop-blur-sm text-sm',
          isCompleted
            ? 'border-l-2 border-l-status-success border-status-success/30 bg-status-success/10 text-foreground'
            : 'border-l-2 border-l-primary border-primary/30 bg-primary/10 text-foreground',
        )}
      >
        <Icon size={16} className={cn('shrink-0 mt-0.5', isCompleted && 'text-status-success-foreground')} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-nowrap min-w-0">
            <span className="text-xs font-medium opacity-70 whitespace-nowrap">{typeLabel}</span>
            <span className="text-xs opacity-50">·</span>
            <span className="text-xs opacity-50 truncate">
              {notification.projectName || t('chatList.noProject')}
              {notification.sessionTitle ? ` - ${notification.sessionTitle}` : ''}
            </span>
          </div>
          <div className="truncate text-sm">{notification.summary}</div>
        </div>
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
