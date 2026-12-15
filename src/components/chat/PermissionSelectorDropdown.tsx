'use client';

import type { PermissionProfile } from '@/types';
import { useState, useCallback, useSyncExternalStore } from 'react';
import { CaretDown, Lock, LockOpen, LockKey } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PromptInputButton } from '@/components/ai-elements/prompt-input';
import {
  CommandListItems,
  CommandListItem,
  CommandListGroup,
} from '@/components/patterns';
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

const relaxedNoticeKey = 'zerone:relaxed-permissions:ask-when-needed:v1';
let acknowledgedInMemory = false;

function subscribeToNotice(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener(relaxedNoticeKey, refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener(relaxedNoticeKey, refresh);
  };
}

function needsRelaxedNotice() {
  if (acknowledgedInMemory) return false;
  try { return localStorage.getItem(relaxedNoticeKey) !== '1'; } catch { return true; }
}

function acknowledgeRelaxedNotice() {
  acknowledgedInMemory = true;
  try { localStorage.setItem(relaxedNoticeKey, '1'); } catch { /* Keep the in-memory acknowledgement. */ }
  window.dispatchEvent(new Event(relaxedNoticeKey));
}

interface PermissionSelectorDropdownProps {
  sessionId?: string;
  permissionProfile: PermissionProfile;
  onPermissionChange: (profile: PermissionProfile) => void;
}

async function persistProfile(sessionId: string | undefined, profile: PermissionProfile): Promise<boolean> {
  if (!sessionId) return true;
  try {
    const res = await fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permission_profile: profile }),
    });
    if (!res.ok) {
      console.warn(`[PermissionSelectorDropdown] PATCH failed: ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[PermissionSelectorDropdown] PATCH error:', err);
    return false;
  }
}

export function PermissionSelectorDropdown({
  sessionId,
  permissionProfile,
  onPermissionChange,
}: PermissionSelectorDropdownProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [warningProfile, setWarningProfile] = useState<'full_access' | 'relaxed' | null>(null);
  const showUpdate = useSyncExternalStore(subscribeToNotice, needsRelaxedNotice, () => false);
  const warnFullAccess = warningProfile === 'full_access';

  const isFullAccess = permissionProfile === 'full_access';

  const handleSelect = useCallback(async (profile: PermissionProfile) => {
    if ((profile === 'full_access' || profile === 'relaxed') && permissionProfile !== profile) {
      setWarningProfile(profile);
      setMenuOpen(false);
      return;
    }
    if (!await persistProfile(sessionId, profile)) return;
    onPermissionChange(profile);
    setMenuOpen(false);
  }, [sessionId, permissionProfile, onPermissionChange]);

  const handleConfirmProfile = useCallback(async () => {
    if (!warningProfile || !await persistProfile(sessionId, warningProfile)) return;
    if (warningProfile === 'relaxed') acknowledgeRelaxedNotice();
    onPermissionChange(warningProfile);
    setWarningProfile(null);
  }, [sessionId, onPermissionChange, warningProfile]);

  const permissionOptions = [
    {
      value: 'default' as const,
      label: t('permission.default'),
      icon: Lock,
      description: t('permission.defaultDesc'),
    },
    {
      value: 'relaxed' as const,
      label: t('permission.relaxed'),
      icon: LockKey,
      description: t('permission.relaxedDesc'),
    },
    {
      value: 'full_access' as const,
      label: t('permission.fullAccess'),
      icon: LockOpen,
      description: t('permission.fullAccessDesc'),
    },
  ];

  const currentOption = permissionOptions.find((o) => o.value === permissionProfile) || permissionOptions[0];
  const Icon = currentOption.icon;

  return (
    <>
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <PromptInputButton
            className={cn(
              "gap-1",
              isFullAccess && "bg-status-error-muted text-status-error-foreground hover:bg-status-error-muted/80",
              permissionProfile === 'relaxed' && "bg-status-info-muted text-status-info-foreground hover:bg-status-info-muted/80"
            )}
          >
            <Icon size={14} className={cn(isFullAccess && "text-status-error-foreground", permissionProfile === 'relaxed' && "text-status-info-foreground")} />
            <span className="text-xs">{currentOption.label}</span>
            <CaretDown size={10} className={cn("transition-transform duration-200", menuOpen && "rotate-180")} />
          </PromptInputButton>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl shadow-lg"
        >
          <CommandListItems className="max-h-[var(--radix-popover-content-available-height)] overflow-x-hidden">
            <CommandListGroup label={t('permission.sessionPermission')}>
              <div className="py-0.5">
                {permissionOptions.map((opt) => {
                  const OptIcon = opt.icon;
                  const isActive = opt.value === permissionProfile;
                  return (
                    <CommandListItem
                      key={opt.value}
                      active={isActive}
                      onClick={() => handleSelect(opt.value)}
                      className="justify-between whitespace-normal"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-xs">
                        <OptIcon
                          size={14}
                          className={cn(
                            opt.value === 'full_access' && "text-status-error-foreground",
                            opt.value === 'relaxed' && "text-status-info-foreground"
                          )}
                        />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span>{opt.label}</span>
                          <span className="text-balance text-[11px] leading-4 text-muted-foreground">
                            {opt.description}
                          </span>
                        </span>
                      </span>
                      <span className="w-3 shrink-0 text-xs">{isActive && '✓'}</span>
                    </CommandListItem>
                  );
                })}
              </div>
            </CommandListGroup>
          </CommandListItems>
        </PopoverContent>
      </Popover>

      <AlertDialog open={showUpdate && permissionProfile === 'relaxed'} onOpenChange={(open) => { if (!open) acknowledgeRelaxedNotice(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('permission.relaxedUpdate')}</AlertDialogTitle>
            <AlertDialogDescription>{t('permission.relaxedWarning')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>{t('permission.acknowledge')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!warningProfile} onOpenChange={(open) => { if (!open) setWarningProfile(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(warnFullAccess ? 'permission.fullAccess' : 'permission.relaxed')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(warnFullAccess ? 'permission.fullAccessWarning' : 'permission.relaxedWarning')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={handleConfirmProfile}
            >
              {t(warnFullAccess ? 'permission.fullAccess' : 'permission.relaxed')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
