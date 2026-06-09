"use client";

import { useState, useCallback, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CaretDown, CaretLeft, Plus } from "@/components/ui/icon";
import { DynamicIcon } from "@/components/ui/dynamic-icon";
import { Button } from "@/components/ui/button";

import { cn } from "@/lib/utils";
import { useTranslation } from "@/hooks/useTranslation";
import { UserPopover } from "@/components/layout/UserPopover";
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
import { useRemoteAgents } from "@/hooks/useRemoteAgents";
import { useAgentActivationStates } from "@/hooks/useAgentActivationStates";
import { getAgentVisualBranding } from "@/lib/agent-branding";
import type { TranslationKey } from "@/i18n";

const SIDEBAR_KEY = "yione:sidebar-collapsed";

const NAV_BTN = "flex w-full justify-start cursor-pointer items-center rounded-md py-3 transition-colors";
const NAV_ICON_WRAP = "flex w-[20px] shrink-0 justify-center";
const NAV_LABEL = "overflow-hidden whitespace-nowrap text-left text-sm transition-opacity duration-200 flex-1";

interface NavRailProps {
  onHoverChatList?: (agentId?: string | null) => void;
  onLeaveChatList?: () => void;
  skipPermissionsActive?: boolean;
  selectedAgentId?: string | null;
  onSelectAgent?: (agentId: string | null) => void;
  hoverShowAgentList?: boolean;
  forceCollapsed?: boolean;
  onForceCollapsedChange?: (collapsed: boolean) => void;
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

export function NavRail({ onHoverChatList, onLeaveChatList, selectedAgentId, onSelectAgent, hoverShowAgentList, forceCollapsed, onForceCollapsedChange }: NavRailProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTranslation();
  const { agents, resolveName } = useRemoteAgents();
  const { activationStates } = useAgentActivationStates();

  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(SIDEBAR_KEY);
      if (saved !== null) return saved === "true";
    }
    const initial = !toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/"));
    return forceCollapsed !== undefined ? forceCollapsed : initial;
  });
  const [, setTextVisible] = useState(() => !collapsed);
  const [textOpacity, setTextOpacity] = useState(() => !collapsed ? 1 : 0);

  useEffect(() => {
    fetch("/api/settings/app")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const val = data?.settings?.sidebar_collapsed;
        if (val !== undefined && val !== "") {
          setCollapsed(val === "true");
          if (val === "true") {
            setTextOpacity(0);
            setTextVisible(false);
          } else {
            setTextOpacity(1);
            setTextVisible(true);
          }
        }
      })
      .catch(() => {});
  }, []);

  const handleCollapsedChange = useCallback((next: boolean) => {
    setCollapsed(next);
    localStorage.setItem(SIDEBAR_KEY, String(next));
    fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { sidebar_collapsed: String(next) } }),
    }).catch(() => {});
    if (next) {
      setTextOpacity(0);
      setTimeout(() => setTextVisible(false), 0);
    } else {
      setTimeout(() => setTextVisible(true), 200);
      setTextOpacity(1);
    }
  }, []);

  const toggleCollapsed = useCallback(() => {
    const next = !collapsed;
    handleCollapsedChange(next);
    // 如果用户手动切换，通知父组件解除强制 collapsed
    if (forceCollapsed && onForceCollapsedChange) {
      onForceCollapsedChange(false);
    }
  }, [collapsed, handleCollapsedChange, forceCollapsed, onForceCollapsedChange]);

  const [toolsExpanded, setToolsExpanded] = useState(
    toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/")),
  );

  const [autoCollapse, setAutoCollapse] = useState(false);
  const [activeAgentIds, setActiveAgentIds] = useState<Set<string>>(new Set());

  const fetchActiveAgents = useCallback(async () => {
    try {
      const res = await fetch("/api/chat/sessions");
      if (res.ok) {
        const data = await res.json();
        const sessions = data.sessions || [];
        const ids = new Set<string>();
        for (const s of sessions) {
          if (s.agent_id && s.agent_id !== 'general') {
            ids.add(s.agent_id);
          } else {
            ids.add('general');
          }
        }
        setActiveAgentIds(ids);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const handleCreated = () => fetchActiveAgents();
    const handleDeleted = () => fetchActiveAgents();
    window.addEventListener("session-created", handleCreated);
    window.addEventListener("session-deleted", handleDeleted);
    return () => {
      window.removeEventListener("session-created", handleCreated);
      window.removeEventListener("session-deleted", handleDeleted);
    };
  }, [fetchActiveAgents]);

  useEffect(() => {
    const timer = setTimeout(() => fetchActiveAgents(), 0);
    return () => clearTimeout(timer);
  }, [fetchActiveAgents]);

  useEffect(() => {
    const doFetch = () => {
      fetch("/api/settings/app")
        .then((res) => res.ok ? res.json() : null)
        .then((data) => {
          setAutoCollapse(data?.settings?.auto_collapse_sidebar === "true");
        })
        .catch(() => { });
    };
    doFetch();
    window.addEventListener("app-settings-changed", doFetch);
    return () => window.removeEventListener("app-settings-changed", doFetch);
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
        "flex shrink-0 flex-col overflow-hidden border-r border-border/50 bg-sidebar transition-[width] duration-200",
        collapsed ? "w-[68px]" : "w-[160px]",
      )}
    >
      {/* Logo */}
      <div className="flex items-center px-2 pt-14 pb-4">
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
      <nav className="flex shrink-0 flex-col gap-1 px-2 pt-2">
        {/* New chat button */}
        <Button
          className={cn(
            NAV_BTN,
            "rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 border-0 shadow-none text-sm font-medium",
          )}
          onClick={() => {
            onSelectAgent?.(null);
            router.push("/chat");
            router.refresh();
            if (autoCollapse && !collapsed) {
              handleCollapsedChange(true);
            }
          }}
        >
          <div className={NAV_ICON_WRAP}>
            <Plus size={20} weight="bold" />
          </div>
          {!collapsed && (
            <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
              {t('chat.newConversation')}
            </span>
          )}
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
              className={cn(
                NAV_BTN,
                isActive
                  ? "bg-primary/10 text-primary font-medium"
                  : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
              )}
              onClick={() => {
                if (item.href === "/agents") {
                  router.push("/agents");
                  if (autoCollapse && !collapsed) {
                    handleCollapsedChange(true);
                  }
                } else if (collapsed) {
                  handleCollapsedChange(false);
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
              {btn}

              {/* Tools sub-items */}
              {item.href === "/tools" && (
                <div
                  className={cn(
                    "ml-4 mt-1 flex flex-col gap-0.5 border-l border-border/50 pl-3 overflow-hidden transition-all duration-200",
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

      <div className="mx-3 my-2 border-t border-border/50" />

      <div className="flex-1 overflow-y-auto px-2">
        <div className="flex flex-col gap-0.5">
          {agents.filter((agent) => activeAgentIds.has(agent.id) && agent.enabled && activationStates[agent.id]).map((agent) => {
            const branding = getAgentVisualBranding(agent.id, agent.config);
            const isSelected = isChatRoute && selectedAgentId === agent.id;
            return (
              <div key={agent.id} className="group">
                <Button
                  variant="ghost"
                  className={cn(
                    NAV_BTN,
                    "w-full justify-between",
                    isSelected
                      ? "bg-primary/10 text-primary font-medium"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                  )}
                  onClick={async () => {
                    onSelectAgent?.(agent.id);
                    const fallbackPath = agent.id === "general" ? '/chat' : `/chat?agent=${agent.id}`;
                    try {
                      const res = await fetch('/api/chat/sessions');
                      if (res.ok) {
                        const data = await res.json();
                        const sessions = data.sessions || [];
                        const agentSession = agent.id === "general"
                          ? sessions.find((s: { agent_id?: string | null }) => !s.agent_id || s.agent_id === 'general')
                          : sessions.find((s: { agent_id?: string | null }) => s.agent_id === agent.id);
                        router.push(agentSession ? `/chat/${agentSession.id}` : fallbackPath);
                        if (autoCollapse && !collapsed) {
                          handleCollapsedChange(true);
                        }
                      }
                    } catch {
                      router.push(fallbackPath);
                      if (autoCollapse && !collapsed) {
                        handleCollapsedChange(true);
                      }
                    }
                  }}
                  onMouseEnter={() => hoverShowAgentList && onHoverChatList?.(agent.id)}
                  onMouseLeave={() => hoverShowAgentList && onLeaveChatList?.()}
                >
                  <div className="flex items-center flex-1 min-w-0 gap-2">
                    <div className={NAV_ICON_WRAP}>
                      <span className="shrink-0" style={{ color: isSelected ? 'inherit' : branding.color }}>
                        <DynamicIcon
                          name={agent.config.iconName}
                          fallback={branding.icon}
                          size={16}
                          color={agent.id === 'general' ? 'currentColor' : branding.color}
                        />
                      </span>
                    </div>
                    <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
                      {resolveName(agent.config.title)}
                    </span>
                  </div>
                  {!collapsed && (
                    <span
                      className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity ml-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        router.push(`/chat?agent=${encodeURIComponent(agent.id)}`);
                      }}
                    >
                      <Plus size={20} weight="bold" />
                    </span>
                  )}
                </Button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mx-3 border-t border-border/50" />

      {/* Bottom section */}
      <div className="flex flex-col gap-1 px-2 py-2">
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
