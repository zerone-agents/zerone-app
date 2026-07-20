'use client';

import { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Lock, LockOpen, LockKey, CaretDown } from '@/components/ui/icon';
import { cn } from '@/lib/utils';

interface ChatPermissionSelectorProps {
  sessionId?: string;
  permissionProfile: 'default' | 'relaxed' | 'full_access';
  onPermissionChange: (profile: 'default' | 'relaxed' | 'full_access') => void;
}

export function ChatPermissionSelector({
  sessionId,
  permissionProfile,
  onPermissionChange,
}: ChatPermissionSelectorProps) {
  const { t } = useTranslation();
  const [showWarning, setShowWarning] = useState(false);

  const handleSelect = (profile: 'default' | 'relaxed' | 'full_access') => {
    if (profile === 'full_access' && permissionProfile !== 'full_access') {
      setShowWarning(true);
      return;
    }
    applyChange(profile);
  };

  const applyChange = async (profile: 'default' | 'relaxed' | 'full_access') => {
    // No sessionId yet (new chat) — local-only update
    if (!sessionId) {
      onPermissionChange(profile);
      return;
    }
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permission_profile: profile }),
      });
      if (!res.ok) {
        console.warn(`[ChatPermissionSelector] PATCH failed: ${res.status}`);
        return;
      }
      onPermissionChange(profile);
    } catch (err) {
      console.warn('[ChatPermissionSelector] PATCH error:', err);
    }
  };

  const isFullAccess = permissionProfile === 'full_access';

  const profileLabel = isFullAccess
    ? t('permission.fullAccess')
    : permissionProfile === 'relaxed'
      ? t('permission.relaxed')
      : t('permission.default');
  const ProfileIcon = isFullAccess ? LockOpen : permissionProfile === 'relaxed' ? LockKey : Lock;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={`gap-1 px-2 py-1 text-xs font-medium ${
              isFullAccess
                ? 'bg-status-error-muted text-status-error-foreground hover:bg-status-error-muted'
                : permissionProfile === 'relaxed'
                  ? 'bg-status-info-muted text-status-info-foreground hover:bg-status-info-muted'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
            }`}
          >
            <ProfileIcon
              size={14}
              className={cn(
                isFullAccess && 'text-status-error-foreground',
                permissionProfile === 'relaxed' && 'text-status-info-foreground',
              )}
            />
            <span>{profileLabel}</span>
            <CaretDown size={10} className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[140px]">
          <DropdownMenuItem onClick={() => handleSelect('default')}>
            <Lock size={14} />
            <span>{t('permission.default')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => handleSelect('relaxed')}>
            <LockKey size={14} />
            <span>{t('permission.relaxed')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => handleSelect('full_access')}>
            <LockOpen size={14} className="text-status-error-foreground" />
            <span>{t('permission.fullAccess')}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={showWarning} onOpenChange={setShowWarning}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('permission.fullAccess')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('permission.fullAccessWarning')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setShowWarning(false);
                applyChange('full_access');
              }}
            >
              {t('permission.fullAccess')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
