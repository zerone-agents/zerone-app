"use client";

import { useState, useCallback, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CaretDown, CaretLeft, Plus } from "@/components/ui/icon";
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
  CronIcon,
} from "@/components/layout/NavIcons";
import type { NavIconProps } from "@/components/layout/NavIcons";
import { agents } from "@/lib/agent-catalog";
import type { TranslationKey } from "@/i18n";

const SIDEBAR_KEY = "yione:sidebar-collapsed";

const NAV_BTN = "flex w-full justify-start cursor-pointer items-center rounded-md py-3 transition-colors";
const NAV_ICON_WRAP = "flex w-[20px] shrink-0 justify-center";
const NAV_LABEL = "overflow-hidden whitespace-nowrap text-left text-sm transition-opacity duration-200 flex-1";

interface NavRailProps {
  onHoverChatList?: () => void;
  onLeaveChatList?: () => void;
  onToggleCronPanel?: () => void;
  skipPermissionsActive?: boolean;
  selectedAgentId?: string | null;
  onSelectAgent?: (agentId: string | null) => void;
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
  { href: "/cron", labelKey: "nav.cron", icon: CronIcon },
  { href: "/mcp", labelKey: "extensions.mcpServers", icon: McpIcon },
  { href: "/cli-tools", labelKey: "nav.cliTools", icon: CliIcon },
  { href: "/bridge", labelKey: "nav.bridge", icon: BridgeIcon },
];

const toolHrefs = toolSubItems.map((i) => i.href);

export function NavRail({ onHoverChatList, onLeaveChatList, onToggleCronPanel, selectedAgentId, onSelectAgent }: NavRailProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTranslation();

  const [collapsed, setCollapsed] = useState(() => !toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/")));
  const [, setTextVisible] = useState(() => !collapsed);
  const [textOpacity, setTextOpacity] = useState(() => !collapsed ? 1 : 0);

  const handleCollapsedChange = useCallback((next: boolean) => {
    setCollapsed(next);
    localStorage.setItem(SIDEBAR_KEY, String(next));
    if (next) {
      setTextOpacity(0);
      setTimeout(() => setTextVisible(false), 0);
    } else {
      setTimeout(() => setTextVisible(true), 200);
      setTextOpacity(1);
    }
  }, []);

  const toggleCollapsed = useCallback(() => {
    handleCollapsedChange(!collapsed);
  }, [collapsed, handleCollapsedChange]);

  const [chatExpanded, setChatExpanded] = useState(true);
  const [toolsExpanded, setToolsExpanded] = useState(
    toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/")),
  );

  const [autoCollapse, setAutoCollapse] = useState(false);

  useEffect(() => {
    fetch("/api/settings/app")
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        setAutoCollapse(data?.settings?.auto_collapse_sidebar === "true");
      })
      .catch(() => { });
  }, [pathname]);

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
      {/* Logo */}
      <div className="flex items-center border-b border-sidebar-border px-2 pt-14 pb-4">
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
        <span className="overflow-hidden whitespace-nowrap text-base font-semibold text-sidebar-foreground transition-opacity duration-200" style={{ opacity: textOpacity }}>
          Yi-One
        </span>
      </div>

      {/* Main navigation */}
      <nav className="flex flex-1 flex-col gap-1 px-2 pt-4">
        {/* New chat button */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-blue-500 text-white hover:bg-blue-600 dark:bg-blue-600 dark:hover:bg-blue-700 border-0 shadow-none py-2 text-sm font-medium"
              onClick={() => {
                onSelectAgent?.(null);
                setChatExpanded(false);
                router.push("/chat");
                router.refresh();
                if (autoCollapse && !collapsed) {
                  setCollapsed(true);
                }
              }}
            >
              <Plus size={16} weight="bold" />
              {!collapsed && <span>开始</span>}
            </Button>
          </TooltipTrigger>
          {!collapsed ? null : (
            <TooltipContent side="right">{t("chatList.newConversation")}</TooltipContent>
          )}
        </Tooltip>

        {primaryNavItems.map((item) => {
          const isActive =
            item.href === "/chat"
              ? false
              : item.href === "/agents"
                ? isAgentsRoute
                : isToolsActive;

          const isExpandable = item.href === "/chat" || item.href === "/tools";
          const isExpanded = item.href === "/chat" ? chatExpanded : toolsExpanded;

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
                  // Clear agent selection so no sub-item is highlighted
                  onSelectAgent?.(null);
                  // Navigate to newchat
                  router.push("/chat");
                  // Toggle sub-menu based on current state
                  if (collapsed) {
                    // When sidebar is collapsed: expand sidebar and expand chat sub-menu
                    handleCollapsedChange(false);
                    setChatExpanded(true);
                  } else {
                    // When sidebar is expanded: toggle chat sub-menu
                    setChatExpanded((prev) => !prev);
                  }
                } else if (item.href === "/agents") {
                  router.push("/agents");
                } else if (collapsed) {
                  handleCollapsedChange(false);
                  setToolsExpanded(true);
                  router.push("/skills");
                } else {
                  setToolsExpanded((prev) => !prev);
                }
              }}
              onMouseEnter={item.href === "/chat" ? onHoverChatList : undefined}
              onMouseLeave={item.href === "/chat" ? onLeaveChatList : undefined}
            >
              <div className={NAV_ICON_WRAP}>
                <item.icon
                  size={20}
                  weight={isActive ? "fill" : "regular"}
                />
              </div>
              <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
                {t(item.labelKey)}
              </span>
              {isExpandable && (
                <span className="shrink-0 transition-opacity duration-200" style={{ opacity: textOpacity }}>
                  <CaretDown
                    size={20}
                    className={cn(
                      isExpanded && "rotate-180"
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

              {/* Chat sub-items: agent list */}
              {item.href === "/chat" && (
                <div
                  className={cn(
                    "ml-4 mt-1 flex flex-col gap-0.5 border-l border-sidebar-border pl-3 overflow-hidden transition-all duration-200",
                    collapsed && "pointer-events-none"
                  )}
                  style={{
                    opacity: !collapsed && chatExpanded ? 1 : 0,
                    maxHeight: chatExpanded && !collapsed ? 300 : 0,
                    marginTop: chatExpanded && !collapsed ? 4 : 0,
                  }}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={async () => {
                      onSelectAgent?.(null);
                      // Navigate to the most recent session without agent_id (default assistant), or new chat if none
                      if (isChatRoute) {
                        // Already on chat route, check if there's a session for default assistant
                        try {
                          const res = await fetch('/api/chat/sessions');
                          if (res.ok) {
                            const data = await res.json();
                            const sessions = data.sessions || [];
                            // Find session without agent_id (default assistant) or first available
                            const defaultSession = sessions.find((s: { agent_id?: string | null }) => !s.agent_id);
                            if (defaultSession) {
                              router.push(`/chat/${defaultSession.id}`);
                            } else {
                              router.push('/chat');
                            }
                          }
                        } catch {
                          router.push('/chat');
                        }
                      } else {
                        router.push('/chat');
                      }
                    }}
                    className={cn(
                      "flex w-full items-center justify-start gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors overflow-hidden whitespace-nowrap text-left",
                      !selectedAgentId
                        ? "bg-primary/10 text-primary"
                        : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                    )}
                  >
                    <ChatIcon size={16} weight={!selectedAgentId ? "fill" : "regular"} className="shrink-0" />
                    <span className="overflow-hidden whitespace-nowrap">{t("chat.yiAssistant")}</span>
                  </Button>

                  {agents.map((agent) => {
                    const AgentIconComp = agent.icon;
                    const isSelected = selectedAgentId === agent.id;
                    return (
                      <Button
                        key={agent.id}
                        type="button"
                        variant="ghost"
                        onClick={async () => {
                          onSelectAgent?.(agent.id);
                          // Navigate to the most recent session for this agent, or new chat if none
                          if (isChatRoute) {
                            // Already on chat route, check if there's a session for this agent
                            try {
                              const res = await fetch('/api/chat/sessions');
                              if (res.ok) {
                                const data = await res.json();
                                const sessions = data.sessions || [];
                                const agentSession = sessions.find((s: { agent_id?: string | null }) => s.agent_id === agent.id);
                                if (agentSession) {
                                  router.push(`/chat/${agentSession.id}`);
                                } else {
                                  router.push(`/chat?agent=${agent.id}`);
                                }
                              }
                            } catch {
                              router.push(`/chat?agent=${agent.id}`);
                            }
                          } else {
                            router.push(`/chat?agent=${agent.id}`);
                          }
                        }}
                        className={cn(
                          "flex w-full items-center justify-start gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors overflow-hidden whitespace-nowrap text-left",
                          isSelected
                            ? "bg-primary/10 text-primary"
                            : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                        )}
                      >
                        <span className="shrink-0" style={{ color: agent.iconColor }}>
                          <AgentIconComp c="currentColor" />
                        </span>
                        <span className="overflow-hidden whitespace-nowrap">{t(agent.titleKey)}</span>
                      </Button>
                    );
                  })}
                </div>
              )}

              {/* Tools sub-items */}
              {item.href === "/tools" && (
                <div
                  className={cn(
                    "ml-4 mt-1 flex flex-col gap-0.5 border-l border-sidebar-border pl-3 overflow-hidden transition-all duration-200",
                    collapsed && "pointer-events-none"
                  )}
                  style={{
                    opacity: !collapsed && toolsExpanded ? 1 : 0,
                    maxHeight: toolsExpanded && !collapsed ? 200 : 0,
                    marginTop: toolsExpanded && !collapsed ? 4 : 0,
                  }}
                >
                  {toolSubItems.map((sub) => {
                    const isSubActive =
                      pathname === sub.href ||
                      pathname.startsWith(sub.href + "/");

                    // Cron uses onToggleCronPanel instead of navigation
                    if (sub.href === "/cron") {
                      return (
                        <Button
                          key={sub.href}
                          type="button"
                          variant="ghost"
                          onClick={onToggleCronPanel}
                          className={cn(
                            "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors overflow-hidden whitespace-nowrap text-left justify-start",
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
                        </Button>
                      );
                    }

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

      {/* Bottom section */}
      <div className="flex flex-col gap-1 border-t border-sidebar-border px-2 py-3">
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
          <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
            {t("nav.collapseSidebar")}
          </span>
        </Button>

        <UserPopover collapsed={collapsed} textOpacity={textOpacity} />

        {/* Settings */}
        <Button
          variant="ghost"
          className={cn(
            NAV_BTN,
            isSettingsActive
              ? "bg-primary/10 text-primary font-medium"
              : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
          )}
          onClick={() => {
            router.push("/settings");
            if (autoCollapse && !collapsed) {
              handleCollapsedChange(true);
            }
          }}
        >
          <div className={NAV_ICON_WRAP}>
            <SettingsIcon
              size={20}
              weight={isSettingsActive ? "fill" : "regular"}
            />
          </div>
          <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
            {t("nav.settings")}
          </span>
        </Button>
      </div>
    </aside>
  );
}
