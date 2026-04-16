"use client";

import { useState, useCallback, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CaretDown, CaretLeft } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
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
  McpIcon,
  CliIcon,
  BridgeIcon,
} from "@/components/layout/NavIcons";
import type { NavIconProps } from "@/components/layout/NavIcons";
import type { TranslationKey } from "@/i18n";

const SIDEBAR_KEY = "yione:sidebar-collapsed";

const NAV_BTN = "flex w-full justify-start cursor-pointer items-center rounded-md py-3 transition-colors";
const NAV_ICON_WRAP = "flex w-[20px] shrink-0 justify-center";
const NAV_LABEL = "overflow-hidden whitespace-nowrap text-left text-sm transition-opacity duration-100 flex-1";

interface NavRailProps {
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
  { href: "/mcp", labelKey: "extensions.mcpServers", icon: McpIcon },
  { href: "/cli-tools", labelKey: "nav.cliTools", icon: CliIcon },
  { href: "/bridge", labelKey: "nav.bridge", icon: BridgeIcon },
];

const toolHrefs = toolSubItems.map((i) => i.href);

export function NavRail({ onToggleChatList }: NavRailProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTranslation();

  // Collapsed state — expand if current route has sub-items, otherwise collapsed
  const [collapsed, setCollapsed] = useState(() => !toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/")));
  const [textMounted, setTextMounted] = useState(() => !collapsed);
  const [textOpacity, setTextOpacity] = useState(() => !collapsed ? 1 : 0);
  useEffect(() => {
    if (collapsed) {
      const fadeTimer = setTimeout(() => setTextOpacity(0), 0);
      const unmountTimer = setTimeout(() => setTextMounted(false), 100);
      return () => { clearTimeout(fadeTimer); clearTimeout(unmountTimer); };
    } else {
      const mountTimer = setTimeout(() => setTextMounted(true), 0);
      const timer = setTimeout(() => setTextOpacity(1), 100);
      return () => { clearTimeout(mountTimer); clearTimeout(timer); };
    }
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

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200",
        collapsed ? "w-[68px]" : "w-[200px]",
      )}
    >
      {/* Logo - consistent vertical position in both states */}
      <div
        className={cn(
          "flex items-center border-b border-sidebar-border px-2 pt-14 pb-4",
        )}
      >
        <div className="flex w-[52px] shrink-0 justify-center">
          <Image
            src="/yi-one.png"
            alt="Yi-One"
            width={44}
            height={44}
            className="shrink-0 h-11 w-11"
            priority
          />
        </div>
        {textMounted && (
          <span className="overflow-hidden whitespace-nowrap text-base font-semibold text-sidebar-foreground transition-opacity duration-100" style={{ opacity: textOpacity }}>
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
            <Button
              variant="ghost"
              className={cn(
                NAV_BTN,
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
              <div className={NAV_ICON_WRAP}>
                <item.icon
                  size={20}
                  weight={isActive ? "fill" : "regular"}
                />
              </div>
              {textMounted && (
                <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
                  {t(item.labelKey)}
                </span>
              )}
              {item.href === "/tools" && textMounted && (
                <span className="shrink-0">
                  <CaretDown
                    size={20}
                    className={cn(
                      "transition-opacity duration-200",
                      toolsExpanded && "rotate-180"
                    )}
                  />
                </span>
              )}
            </Button>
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
              {item.href === "/tools" && textMounted && toolsExpanded && (
                <div className="ml-4 mt-1 flex flex-col gap-0.5 border-l border-sidebar-border pl-3 overflow-hidden">
                  {toolSubItems.map((sub) => {
                    const isSubActive =
                      pathname === sub.href ||
                      pathname.startsWith(sub.href + "/");
                    return (
                      <Link
                        key={sub.href}
                        href={sub.href}
                        className={cn(
                          "flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors overflow-hidden whitespace-nowrap",
                          isSubActive
                            ? "bg-primary/10 text-primary"
                            : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                        )}
                      >
                        <sub.icon
                          size={16}
                          weight={isSubActive ? "fill" : "regular"}
                          className="shrink-0"
                        />
                        <span className="overflow-hidden whitespace-nowrap">{t(sub.labelKey)}</span>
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
        <Button
          variant="ghost"
          className={cn(
            NAV_BTN,
            "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
          )}
          onClick={toggleCollapsed}
        >
          <div className={NAV_ICON_WRAP}>
            <CaretLeft
              size={20}
              weight="regular"
              className={cn(
                "transition-transform duration-200",
                collapsed && "rotate-180"
              )}
            />
          </div>
          {textMounted && (
            <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
              {t("nav.collapseSidebar")}
            </span>
          )}
        </Button>

        {/* Avatar */}
        <UserPopover collapsed={collapsed} textMounted={textMounted} textOpacity={textOpacity} />

        {/* Settings */}
        <Button
          variant="ghost"
          className={cn(
            NAV_BTN,
            isSettingsActive
              ? "bg-primary/10 text-primary font-medium"
              : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
          )}
          asChild
        >
          <Link href="/settings">
            <div className={NAV_ICON_WRAP}>
              <SettingsIcon
                size={20}
                weight={isSettingsActive ? "fill" : "regular"}
              />
            </div>
            {textMounted && (
              <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
                {t("nav.settings")}
              </span>
            )}
          </Link>
        </Button>
      </div>
    </aside>
  );
}
