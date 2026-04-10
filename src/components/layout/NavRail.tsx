"use client";

import { useState, useCallback, useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CaretDown, CaretLeft, CaretRight } from "@/components/ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/hooks/useTranslation";
import { UserPopover } from "@/components/layout/UserPopover";
import {
  ChatIcon,
  AgentIcon,
  ToolIcon,
  SettingsIcon,
  SkillIcon,
  GalleryIcon,
  McpIcon,
  CliIcon,
  BridgeIcon,
} from "@/components/layout/NavIcons";
import type { NavIconProps } from "@/components/layout/NavIcons";
import type { TranslationKey } from "@/i18n";

const SIDEBAR_KEY = "yione:sidebar-collapsed";

interface NavRailProps {
  chatListOpen: boolean;
  onToggleChatList: () => void;
  skipPermissionsActive?: boolean;
}

interface NavItem {
  href: string;
  labelKey: TranslationKey;
  icon: React.ComponentType<NavIconProps>;
}

const primaryNavItems: NavItem[] = [
  { href: "/chat", labelKey: "nav.chats", icon: ChatIcon },
  { href: "/agents", labelKey: "nav.agents", icon: AgentIcon },
  { href: "/tools", labelKey: "nav.tools", icon: ToolIcon },
];

const toolSubItems: NavItem[] = [
  { href: "/skills", labelKey: "extensions.skills", icon: SkillIcon },
  { href: "/gallery", labelKey: "gallery.title", icon: GalleryIcon },
  { href: "/mcp", labelKey: "extensions.mcpServers", icon: McpIcon },
  { href: "/cli-tools", labelKey: "nav.cliTools", icon: CliIcon },
  { href: "/bridge", labelKey: "nav.bridge", icon: BridgeIcon },
];

const toolHrefs = toolSubItems.map((i) => i.href);

export function NavRail({ onToggleChatList, chatListOpen }: NavRailProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTranslation();

  // Collapsed state — expand if current route has sub-items, otherwise collapsed
  const [collapsed, setCollapsed] = useState(() => !toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/")));
  // Delayed text visibility to avoid layout mess during width transition
  const [textVisible, setTextVisible] = useState(!collapsed);
  useEffect(() => {
    if (!collapsed) {
      const timer = setTimeout(() => setTextVisible(true), 200);
      return () => clearTimeout(timer);
    }
    setTextVisible(false);
  }, [collapsed]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(SIDEBAR_KEY, String(next));
      return next;
    });
  }, []);

  const [toolsExpanded, setToolsExpanded] = useState(
    toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/")),
  );

  const isChatRoute = pathname === "/chat" || pathname.startsWith("/chat/");
  const isAgentsRoute = pathname === "/agents" || pathname.startsWith("/agents/");
  const isSettingsActive =
    pathname === "/settings" || pathname.startsWith("/settings/");
  const isToolsActive = toolHrefs.some(
    (r) => pathname === r || pathname.startsWith(r + "/"),
  );

  // Redirect /tools to first sub-item
  useEffect(() => {
    if (pathname === "/tools") {
      router.replace("/skills");
    }
  }, [pathname, router]);

  // Auto-expand tools when a sub-route becomes active
  useEffect(() => {
    if (isToolsActive && !toolsExpanded) {
      setToolsExpanded(true);
    }
  }, [isToolsActive, toolsExpanded]);

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200",
        collapsed ? "w-[68px]" : "w-[200px]",
      )}
    >
      {/* Logo */}
      <div
        className={cn(
          "flex items-center border-b border-sidebar-border",
          collapsed ? "justify-center px-0 pt-14 pb-4" : "gap-2.5 px-4 pt-14 pb-4",
        )}
      >
        {/* lint-allow-raw-color: static brand logo */}
        <img
          src="/yi-one.png"
          alt="Yi-One"
          className={cn("shrink-0", collapsed ? "h-6 w-6" : "h-7 w-7")}
        />
        {textVisible && (
          <span className="text-base font-semibold text-sidebar-foreground">
            Yi-One
          </span>
        )}
      </div>

      {/* Main navigation */}
      <nav className="flex flex-1 flex-col gap-1 px-2 pt-4">
        {primaryNavItems.map((item) => {
          const isActive =
            item.href === "/chat"
              ? isChatRoute && !isToolsActive && !isAgentsRoute
              : item.href === "/agents"
                ? isAgentsRoute
                : isToolsActive;

          const btn = (
            <button
              type="button"
              className={cn(
                "flex w-full cursor-pointer items-center rounded-md transition-colors",
                collapsed
                  ? "justify-center px-3 py-3"
                  : "gap-3 px-3 py-3",
                isActive
                  ? "bg-primary/10 text-primary font-medium"
                  : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
              )}
              onClick={() => {
                if (item.href === "/chat") {
                  if (!isChatRoute) {
                    router.push("/chat");
                  }
                  // Always ensure chat list is visible when clicking chat nav
                  onToggleChatList();
                } else if (item.href === "/agents") {
                  router.push("/agents");
                } else if (collapsed) {
                  // When collapsed, expand sidebar and navigate to first sub-item
                  setCollapsed(false);
                  setToolsExpanded(true);
                  router.push("/skills");
                } else {
                  setToolsExpanded((prev) => !prev);
                }
              }}
            >
              <item.icon
                size={20}
                weight={isActive ? "fill" : "regular"}
              />
              {textVisible && (
                <>
                  <span className="flex-1 text-left text-sm">
                    {t(item.labelKey)}
                  </span>
                  {item.href === "/tools" && (
                    <CaretDown
                      size={14}
                      className={cn(
                        "shrink-0 transition-transform duration-200",
                        toolsExpanded && "rotate-180",
                      )}
                    />
                  )}
                </>
              )}
            </button>
          );

          return (
            <div key={item.href}>
              {collapsed ? (
                <Tooltip>
                  <TooltipTrigger asChild>{btn}</TooltipTrigger>
                  <TooltipContent side="right">
                    {t(item.labelKey)}
                  </TooltipContent>
                </Tooltip>
              ) : (
                btn
              )}

              {/* Tools sub-items (only when expanded) */}
              {item.href === "/tools" && textVisible && toolsExpanded && (
                <div className="ml-4 mt-0.5 flex flex-col gap-0.5 border-l border-sidebar-border pl-3">
                  {toolSubItems.map((sub) => {
                    const isSubActive =
                      pathname === sub.href ||
                      pathname.startsWith(sub.href + "/");
                    return (
                      <Link
                        key={sub.href}
                        href={sub.href}
                        className={cn(
                          "flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors",
                          isSubActive
                            ? "bg-primary/10 text-primary"
                            : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                        )}
                      >
                        <sub.icon
                          size={16}
                          weight={isSubActive ? "fill" : "regular"}
                        />
                        <span>{t(sub.labelKey)}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Bottom section: collapse toggle + avatar + settings */}
      <div className="flex flex-col gap-1 border-t border-sidebar-border px-2 py-3">
        {/* Collapse/expand toggle */}
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-center rounded-md px-0 py-3 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
                onClick={toggleCollapsed}
              >
                <CaretRight size={20} weight="regular" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              {t("nav.expandSidebar")}
            </TooltipContent>
          </Tooltip>
        ) : (
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
            onClick={toggleCollapsed}
          >
            <CaretLeft size={20} weight="regular" />
            {textVisible && <span>{t("nav.collapseSidebar")}</span>}
          </button>
        )}

        {/* Avatar */}
        <UserPopover collapsed={collapsed} />

        {/* Settings */}
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                href="/settings"
                className={cn(
                  "flex w-full items-center justify-center rounded-md px-0 py-3 transition-colors",
                  isSettingsActive
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                )}
              >
                <SettingsIcon
                  size={20}
                  weight={isSettingsActive ? "fill" : "regular"}
                />
              </Link>
            </TooltipTrigger>
            <TooltipContent side="right">{t("nav.settings")}</TooltipContent>
          </Tooltip>
        ) : (
          <Link
            href="/settings"
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-3 text-sm transition-colors",
              isSettingsActive
                ? "bg-primary/10 text-primary font-medium"
                : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
            )}
          >
            <SettingsIcon
              size={20}
              weight={isSettingsActive ? "fill" : "regular"}
            />
            {textVisible && <span>{t("nav.settings")}</span>}
          </Link>
        )}
      </div>
    </aside>
  );
}
