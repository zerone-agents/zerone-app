"use client";

import { useState, useEffect, memo } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BatteryWarning, CaretDown, NotePencil, SpinnerGap } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";

import { cn } from "@/lib/utils";
import { navigateToNewChat } from "@/lib/new-chat-navigation";
import { useTranslation } from "@/hooks/useTranslation";
import { useUserInfo } from "@/hooks/useUserInfo";
import { useCronUnread } from "@/hooks/useCronUnread";
import { useMemoryFootprintsUnread } from "@/hooks/useMemoryFootprintsUnread";
import {
  AgentIcon,
  ToolIcon,
  SettingsIcon,
  SkillIcon,
  McpIcon,
  CliIcon,
  BridgeIcon,
  CronIcon,
  MemoryIcon,
} from "@/components/layout/NavIcons";
import type { NavIconProps } from "@/components/layout/NavIcons";
import { SessionListSection } from "@/components/layout/SessionListSection";
import { UpdateButton } from "@/components/layout/UpdateButton";
import type { TranslationKey } from "@/i18n";
import { useAppActivityKeepaliveBatteryWarning } from "@/hooks/useAppActivityKeepaliveBatteryWarning";
import { usePanel } from '@/hooks/usePanel';

const NAV_BTN = "flex w-full justify-start cursor-pointer items-center rounded-md py-2 transition-colors";
const NAV_ICON_WRAP = "flex w-[20px] shrink-0 justify-center";
const NAV_LABEL = "overflow-hidden whitespace-nowrap text-left text-sm transition-opacity duration-200 flex-1";
const NAV_BTN_ACTIVATED = "bg-primary/10 text-primary/80 font-medium hover:bg-primary/15 hover:text-primary";
const NAV_BTN_DEFAULT = "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground";

interface NavRailProps {
  open: boolean;
  width?: number;
  onSessionSelected?: () => void;
  showUpdateButton?: boolean;
}

interface NavItem {
  href: string;
  labelKey: TranslationKey;
  icon: React.ComponentType<NavIconProps>;
}

const primaryNavItems: NavItem[] = [
  { href: "/agents", labelKey: "nav.agents", icon: AgentIcon },
  { href: "/tools", labelKey: "nav.tools", icon: ToolIcon },
];

const toolSubItems: NavItem[] = [
  { href: "/skills", labelKey: "extensions.skills", icon: SkillIcon },
  { href: "/memory", labelKey: "nav.memory", icon: MemoryIcon },
  { href: "/cron", labelKey: "nav.cron", icon: CronIcon },
  { href: "/mcp", labelKey: "extensions.mcpServers", icon: McpIcon },
  { href: "/cli-tools", labelKey: "nav.cliTools", icon: CliIcon },
  { href: "/bridge", labelKey: "nav.bridge", icon: BridgeIcon },
];

const toolHrefs = toolSubItems.map((i) => i.href);

export const NavRail = memo(function NavRail({ open, width = 240, onSessionSelected, showUpdateButton = false }: NavRailProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTranslation();
  const { confirmPreviewNavigation } = usePanel();
  const { userInfo, loading: userInfoLoading } = useUserInfo();
  const { taskIds: unreadCronTaskIds } = useCronUnread();
  const { hasUnread: hasUnreadMemoryFootprints } = useMemoryFootprintsUnread();
  const showBatteryWarning = useAppActivityKeepaliveBatteryWarning();
  const hasUnreadCron = unreadCronTaskIds.size > 0;
  const hasUnreadTools = hasUnreadCron || hasUnreadMemoryFootprints;
  const userName = userInfo?.display_name?.trim() || userInfo?.username?.trim() || '';
  const userInitial = Array.from(userName)[0]?.toLocaleUpperCase();

  const isActiveToolsRoute = toolHrefs.some(
    (r) => pathname === r || pathname.startsWith(r + "/"),
  );

  const isAgentsRoute = pathname === "/agents" || pathname.startsWith("/agents/");
  const isChatRoute = pathname === "/chat";
  const isSettingsActive =
    pathname === "/settings" || pathname.startsWith("/settings/");
  const isToolsActive = isActiveToolsRoute;

  const [toolsExpanded, setToolsExpanded] = useState(isActiveToolsRoute);

  useEffect(() => {
    if (pathname === "/tools") {
      router.replace("/skills");
    }
    if (!isActiveToolsRoute) {
      requestAnimationFrame(() => setToolsExpanded(false));
    }
  }, [pathname, router, isActiveToolsRoute]);

  return (
    <aside
      className={cn(
        "relative flex shrink-0 flex-col overflow-hidden bg-sidebar transition-[width] duration-200",
      )}
      style={{ width: open ? width : 0 }}
    >
      {showUpdateButton && <UpdateButton />}
      {open && (
        <>
          <nav className="flex shrink-0 flex-col gap-1 px-2 pt-12 pb-1">
            <Button
              variant="ghost"
              className={cn(
                NAV_BTN,
                isChatRoute
                  ? NAV_BTN_ACTIVATED
                  : NAV_BTN_DEFAULT,
              )}
              onClick={() => {
                if (!isChatRoute && !confirmPreviewNavigation()) return;
                setToolsExpanded(false);
                navigateToNewChat(router);
                window.dispatchEvent(new Event('sidebar-item-clicked'));
              }}
            >
              <div className={NAV_ICON_WRAP}>
                <NotePencil size={20} weight={isChatRoute ? "fill" : "regular"} />
              </div>
              <span className={NAV_LABEL}>
                {t('chat.newConversation')}
              </span>
            </Button>

            {primaryNavItems.map((item) => {
              const isActive =
                item.href === "/agents"
                  ? isAgentsRoute
                  : isToolsActive;

              const isExpandable = item.href === "/tools";
              const isExpanded = toolsExpanded;

              const btn = (
                <Button
                  variant="ghost"
                  key={item.href}
                  className={cn(
                    NAV_BTN,
                    isActive
                      ? NAV_BTN_ACTIVATED
                      : NAV_BTN_DEFAULT,
                  )}
                  onClick={() => {
                    if (item.href === "/agents") {
                      if (!isAgentsRoute && !confirmPreviewNavigation()) return;
                      setToolsExpanded(false);
                      router.push("/agents");
                      window.dispatchEvent(new Event('sidebar-item-clicked'));
                    } else {
                      setToolsExpanded((prev) => !prev);
                    }
                  }}
                >
                  <div className={NAV_ICON_WRAP}>
                    <item.icon
                      size={20}
                      weight={isActive ? "fill" : "regular"}
                    />
                  </div>
                  <span className={NAV_LABEL}>
                    {t(item.labelKey)}
                  </span>
                  {isExpandable && (
                    <span className="shrink-0 flex items-center gap-1">
                      {hasUnreadTools && <span className="h-2 w-2 rounded-full bg-status-warning" aria-label={t('memory.footprints.unread')} />}
                      <CaretDown
                        size={20}
                        className={cn(
                          "transition-transform duration-200",
                          isExpanded && "rotate-180"
                        )}
                      />
                    </span>
                  )}
                </Button>
              );

              return (
                <div key={item.href}>
                  {btn}

                  {item.href === "/tools" && (
                    <div
                      className={cn(
                        "ml-4 mt-1 flex flex-col gap-0.5 border-l border-border/50 pl-1 overflow-hidden transition-all duration-200",
                      )}
                      style={{
                        opacity: toolsExpanded ? 1 : 0,
                        maxHeight: toolsExpanded ? 200 : 0,
                        marginTop: toolsExpanded ? 4 : 0,
                      }}
                    >
                      {toolSubItems.map((sub) => {
                        const isSubActive =
                          pathname === sub.href ||
                          pathname.startsWith(sub.href + "/");

                        return (
                          <Link
                            key={sub.href}
                            href={sub.href}
                            className={cn(
                              "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] font-medium transition-colors overflow-hidden whitespace-nowrap",
                              isSubActive
                                ? NAV_BTN_ACTIVATED
                                : NAV_BTN_DEFAULT,
                            )}
                            onClick={(event) => {
                              if (!isSubActive && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !confirmPreviewNavigation()) {
                                event.preventDefault();
                                return;
                              }
                              window.dispatchEvent(new Event('sidebar-item-clicked'));
                            }}
                          >
                            <sub.icon
                              size={16}
                              weight={isSubActive ? "fill" : "regular"}
                              className="shrink-0"
                            />
                            <span className="overflow-hidden whitespace-nowrap">{t(sub.labelKey)}</span>
                            {sub.href === '/memory' && hasUnreadMemoryFootprints && <span className="ml-auto h-2 w-2 rounded-full bg-status-warning" aria-label={t('memory.footprints.unread')} />}
                            {sub.href === '/cron' && hasUnreadCron && <span className="ml-auto h-2 w-2 rounded-full bg-status-warning" aria-label="Unread Cron executions" />}
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>

          <div className="mx-3 my-2 border-t border-border/50" />

          <SessionListSection onSessionSelected={() => { setToolsExpanded(false); onSessionSelected?.(); window.dispatchEvent(new Event('sidebar-item-clicked')); }} />

          <div className="mx-3 border-t border-border/50" />

          <div className="flex flex-col gap-1 px-2 py-2">
            <Button
              variant="ghost"
              className={cn(
                "flex w-full justify-start cursor-pointer items-center rounded-md py-3 transition-colors text-sm",
                "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
              )}
              aria-label={userInfoLoading ? t("common.loading") : userInfo?.display_name || userInfo?.username || t("auth.login")}
              aria-busy={userInfoLoading}
            >
              <div className={NAV_ICON_WRAP}>
                {userInfoLoading ? (
                  <SpinnerGap size={20} className="animate-spin" />
                ) : userInitial ? (
                  <span
                    aria-hidden
                    className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 text-[11px] font-medium text-primary"
                  >
                    {userInitial}
                  </span>
                ) : (
                  <UserIdentityIcon />
                )}
              </div>
              <span className={NAV_LABEL}>
                {userInfoLoading ? t("common.loading") : userInfo?.display_name || userInfo?.username || t("auth.login")}
              </span>
            </Button>

            <Button
              variant="ghost"
              className={cn(
                NAV_BTN,
                isSettingsActive
                  ? NAV_BTN_ACTIVATED
                  : NAV_BTN_DEFAULT,
              )}
              onClick={() => {
                if (!isSettingsActive && !confirmPreviewNavigation()) return;
                setToolsExpanded(false);
                router.push("/settings");
                window.dispatchEvent(new Event('sidebar-item-clicked'));
              }}
            >
              <div className={NAV_ICON_WRAP}>
                <SettingsIcon
                  size={20}
                  weight={isSettingsActive ? "fill" : "regular"}
                />
              </div>
              <span className={NAV_LABEL}>
                {t("nav.settings")}
              </span>
              {showBatteryWarning && <BatteryWarning size={14} className="mr-2 shrink-0 text-status-warning-foreground" />}
            </Button>
          </div>
        </>
      )}
    </aside>
  );
});

function UserIdentityIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="1.5" />
      <path d="M4 21c0-4.418 3.582-8 8-8s8 3.582 8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
