"use client";

import { useState, useCallback } from "react";
import { createPortal } from "react-dom";
import {
  Copy,
  Crown,
  Phone,
  SignOut,
  Check,
  X,
} from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/hooks/useTranslation";
import { useUserInfo } from "@/hooks/useUserInfo";
import { isWebMode, login as webLogin, logout as webLogout } from "@/lib/web-auth";
import type { TranslationKey } from "@/i18n";

export function UserPopover({ textMounted, textOpacity }: { collapsed?: boolean; textMounted: boolean; textOpacity: number }) {
  const { t } = useTranslation();
  const { userInfo, refresh } = useUserInfo();
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);

  const handleCopy = useCallback((text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, []);

  const handleLogout = useCallback(async () => {
    setOpen(false);
    if (isWebMode) {
      await webLogout();
      window.dispatchEvent(new Event('auth-status-changed'));
      refresh();
      return;
    }
    window.electronAPI?.auth?.logout?.().then(() => refresh());
  }, [refresh]);

  const handleLogin = useCallback(async () => {
    setOpen(false);
    if (isWebMode) {
      await webLogin();
      return;
    }
    await window.electronAPI?.auth?.login?.();
    refresh();
  }, [refresh]);

  const isWeb = typeof window !== 'undefined' && isWebMode;

  const trigger = (
    <Button
      variant="ghost"
      className={cn(
        "flex w-full justify-start cursor-pointer items-center rounded-md py-3 transition-colors text-sm",
        "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
      )}
      onClick={() => {
        if (isWeb) return;
        if (userInfo) {
          setOpen((prev) => !prev);
        } else {
          handleLogin();
        }
      }}
    >
      <div className="flex w-[20px] shrink-0 justify-center">
        {userInfo?.avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={userInfo.avatar}
            alt={userInfo.display_name || userInfo.username}
            className="h-5 w-5 rounded-full object-cover"
          />
        ) : (
          <UserIcon size={20} />
        )}
      </div>
      {textMounted && (
        <span className="overflow-hidden whitespace-nowrap text-left text-sm transition-opacity duration-100 flex-1" style={{ opacity: textOpacity }}>
          {isWeb ? t("nav.settings") : (userInfo?.display_name || userInfo?.username || t("auth.login"))}
        </span>
      )}
    </Button>
  );

  return (
    <>
      {trigger}
      {open && userInfo && typeof window !== "undefined" && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/20" onClick={() => setOpen(false)} />
          <div className="relative z-10 w-[460px] max-h-[85vh] overflow-y-auto animate-in fade-in-0 zoom-in-95 rounded-xl border bg-popover shadow-xl">
            <LoggedInPanel userInfo={userInfo} t={t} copied={copied} onCopy={handleCopy} onLogout={handleLogout} onClose={() => setOpen(false)} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/* ── Logged-in panel ───────────────────────────────────────────── */

function LoggedInPanel({
  userInfo,
  t,
  copied,
  onCopy,
  onLogout,
  onClose,
}: {
  userInfo: { display_name?: string; username?: string; id?: string; email?: string; avatar?: string };
  t: (key: TranslationKey) => string;
  copied: boolean;
  onCopy: (text: string) => void;
  onLogout: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-col">
      {/* Gradient header */}
      <div
        className="relative flex flex-col items-center gap-3 px-6 pb-6 pt-8"
        style={{
          background: "linear-gradient(135deg, oklch(0.7 0.18 260) 0%, oklch(0.45 0.28 260) 100%)",
        }}
      >
        {/* Close button */}
        <Button
          variant="ghost"
          className="absolute top-2 right-2 rounded-full p-1 text-white/60 transition-colors hover:bg-white/10 hover:text-white"
          onClick={onClose}
        >
          <X size={16} weight="bold" />
        </Button>

        {/* Avatar */}
        {userInfo.avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={userInfo.avatar}
            alt={userInfo.display_name || userInfo.username}
            className="h-14 w-14 rounded-full border-2 border-white/30 object-cover"
          />
        ) : (
          <div className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-white/30 bg-white/20">
            <svg width="28" height="28" viewBox="0 0 28 28" fill="none" className="text-white">
              <circle cx="14" cy="10" r="5" fill="currentColor" />
              <path d="M4 25c0-5.523 4.477-10 10-10s10 4.477 10 10" fill="currentColor" opacity="0.6" />
            </svg>
          </div>
        )}

        {/* User name */}
        <span className="text-base font-semibold text-white">
          {userInfo.display_name || userInfo.username}
        </span>
      </div>

      {/* Content area */}
      <div className="flex flex-col gap-4 px-5 py-4">
        {/* User info cards */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg bg-primary/5 px-3 py-2.5">
            <div className="mb-1 text-[11px] font-medium text-primary/70">
              {t("userPopover.username")}
            </div>
            <div className="truncate text-[13px] font-medium text-foreground">
              {userInfo.display_name || userInfo.username || "-"}
            </div>
          </div>
          <div className="rounded-lg bg-primary/5 px-3 py-2.5">
            <div className="mb-1 text-[11px] font-medium text-primary/70">
              {t("userPopover.userId")}
            </div>
            <div className="flex items-center gap-1">
              <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
                {userInfo.id || "-"}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-primary/60 transition-colors hover:text-primary"
                onClick={() => userInfo.id && onCopy(userInfo.id)}
              >
                {copied ? <Check size={13} weight="bold" /> : <Copy size={13} />}
              </Button>
            </div>
          </div>
          <div className="rounded-lg bg-primary/5 px-3 py-2.5">
            <div className="mb-1 text-[11px] font-medium text-primary/70">
              {t("userPopover.email")}
            </div>
            <div className="truncate text-[13px] font-medium text-foreground">
              {userInfo.email || "-"}
            </div>
          </div>
        </div>

        {/* Tagline */}
        <div className="text-center text-lg font-bold text-primary">
          {t("userPopover.workingTagline")}
        </div>

        {/* Plan selection */}
        <div>
          <div className="mb-2.5 flex items-center gap-1.5">
            <Crown size={16} weight="fill" className="text-primary" />
            <span className="text-sm font-semibold text-foreground">
              {t("userPopover.planTitle")}
            </span>
            <span className="text-sm text-muted-foreground">
              {t("userPopover.planSubtitle")}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {/* Lite plan */}
            <div className="relative flex flex-col gap-2 rounded-lg border border-primary/20 bg-primary/[0.03] p-3">
              <span className="inline-flex w-fit items-center rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                {t("userPopover.currentPlan")}
              </span>
              <div className="text-sm font-bold text-foreground">
                {t("userPopover.liteName")}
              </div>
              <div className="text-base font-bold text-primary">
                {t("userPopover.litePrice")}
              </div>
              <span className="inline-flex w-fit items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                {t("userPopover.liteBadge")}
              </span>
              <div className="text-[11px] text-muted-foreground">
                {t("userPopover.validUntil")}
              </div>
              <div className="flex flex-col gap-1.5 pt-1">
                <div className="flex items-start gap-1.5 text-[12px] text-muted-foreground">
                  <Check size={13} weight="bold" className="mt-0.5 shrink-0 text-primary" />
                  <span>{t("userPopover.liteFeature1")}</span>
                </div>
                <div className="flex items-start gap-1.5 text-[12px] text-muted-foreground">
                  <Check size={13} weight="bold" className="mt-0.5 shrink-0 text-primary" />
                  <span>{t("userPopover.liteFeature2")}</span>
                </div>
              </div>
            </div>

            {/* Pro plan */}
            <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
              <div className="text-sm font-bold text-foreground">
                {t("userPopover.proName")}
              </div>
              <div className="flex flex-col gap-1.5 pt-1">
                <div className="flex items-start gap-1.5 text-[12px] text-muted-foreground">
                  <Check size={13} weight="bold" className="mt-0.5 shrink-0 text-primary" />
                  <span>{t("userPopover.proFeature1")}</span>
                </div>
                <div className="flex items-start gap-1.5 text-[12px] text-muted-foreground">
                  <Check size={13} weight="bold" className="mt-0.5 shrink-0 text-primary" />
                  <span>{t("userPopover.proFeature2")}</span>
                </div>
                <div className="flex items-start gap-1.5 text-[12px] text-muted-foreground">
                  <Check size={13} weight="bold" className="mt-0.5 shrink-0 text-primary" />
                  <span>{t("userPopover.proFeature3")}</span>
                </div>
              </div>
              {/* Upgrade consultation */}
              <div className="mt-auto rounded-md bg-primary/5 px-3 py-2 text-center">
                <div className="text-[11px] font-medium text-primary/70">
                  {t("userPopover.upgradeConsult")}
                </div>
                <div className="flex items-center justify-center gap-1 text-sm font-bold text-primary">
                  <Phone size={13} weight="fill" />
                  400-858-9728
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Logout button */}
      <div className="border-t px-5 py-3">
        <Button
          variant="ghost"
          className="flex w-full items-center justify-center gap-2 rounded-md py-2 text-sm font-medium text-status-error transition-colors hover:bg-status-error/5"
          onClick={onLogout}
        >
          <SignOut size={15} weight="regular" />
          {t("auth.logout")}
        </Button>
      </div>
    </div>
  );
}

/* ── Default user icon ─────────────────────────────────────────── */

function UserIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
    >
      <circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M4 21c0-4.418 3.582-8 8-8s8 3.582 8 8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
