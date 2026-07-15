'use client';

import { useRef, useState, useEffect, useCallback } from 'react';
import { CaretDown, Lock, LockOpen, LockKey } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import { PromptInputButton } from '@/components/ai-elements/prompt-input';
import {
  CommandList,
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

interface PermissionSelectorDropdownProps {
  sessionId?: string;
  permissionProfile: 'default' | 'relaxed' | 'full_access';
  onPermissionChange: (profile: 'default' | 'relaxed' | 'full_access') => void;
}

async function persistProfile(sessionId: string | undefined, profile: 'default' | 'relaxed' | 'full_access'): Promise<boolean> {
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
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showWarning, setShowWarning] = useState(false);

  const isFullAccess = permissionProfile === 'full_access';

  // Click outside to close menu
  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  const handleSelect = useCallback(async (profile: 'default' | 'relaxed' | 'full_access') => {
    if (profile === 'full_access' && permissionProfile !== 'full_access') {
      setShowWarning(true);
      setMenuOpen(false);
      return;
    }
    if (!await persistProfile(sessionId, profile)) return;
    onPermissionChange(profile);
    setMenuOpen(false);
  }, [sessionId, permissionProfile, onPermissionChange]);

  const handleConfirmFullAccess = useCallback(async () => {
    if (!await persistProfile(sessionId, 'full_access')) return;
    onPermissionChange('full_access');
    setShowWarning(false);
  }, [sessionId, onPermissionChange]);

  const permissionOptions = [
    {
      value: 'default' as const,
      label: t('permission.default' as TranslationKey),
      icon: Lock,
      description: t('permission.defaultDesc' as TranslationKey),
    },
    {
      value: 'relaxed' as const,
      label: t('permission.relaxed' as TranslationKey),
      icon: LockKey,
      description: t('permission.relaxedDesc' as TranslationKey),
    },
    {
      value: 'full_access' as const,
      label: t('permission.fullAccess' as TranslationKey),
      icon: LockOpen,
      description: t('permission.fullAccessDesc' as TranslationKey),
    },
  ];

  const currentOption = permissionOptions.find((o) => o.value === permissionProfile) || permissionOptions[0];
  const Icon = currentOption.icon;

  return (
    <>
      <div className="relative" ref={menuRef}>
        <PromptInputButton
          onClick={() => setMenuOpen((prev) => !prev)}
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

        {menuOpen && (
          <CommandList className="w-56 mb-1.5">
            <CommandListItems>
              <CommandListGroup label={t('permission.sessionPermission' as TranslationKey)}>
                <div className="py-0.5">
                  {permissionOptions.map((opt) => {
                    const OptIcon = opt.icon;
                    const isActive = opt.value === permissionProfile;
                    return (
                      <CommandListItem
                        key={opt.value}
                        active={isActive}
                        onClick={() => handleSelect(opt.value)}
                        className="justify-between"
                      >
                        <span className="text-xs flex items-center gap-2">
                          <OptIcon
                            size={14}
                            className={cn(
                              opt.value === 'full_access' && "text-status-error-foreground",
                              opt.value === 'relaxed' && "text-status-info-foreground"
                            )}
                          />
                          <span className="flex flex-col">
                            <span>{opt.label}</span>
                            <span className="text-[10px] text-muted-foreground">
                              {opt.description}
                            </span>
                          </span>
                        </span>
                        {isActive && <span className="text-xs">&#10003;</span>}
                      </CommandListItem>
                    );
                  })}
                </div>
              </CommandListGroup>
            </CommandListItems>
          </CommandList>
        )}
      </div>

      <AlertDialog open={showWarning} onOpenChange={setShowWarning}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('permission.fullAccess' as TranslationKey)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('permission.fullAccessWarning' as TranslationKey)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel' as TranslationKey)}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={handleConfirmFullAccess}
            >
              {t('permission.fullAccess' as TranslationKey)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
