"use client";

import { useState, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CaretDown, Plus } from "@/components/ui/icon";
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
} from "@/components/layout/NavIcons";
import type { NavIconProps } from "@/components/layout/NavIcons";
import { SessionListSection } from "@/components/layout/SessionListSection";
import type { TranslationKey } from "@/i18n";

const NAV_BTN = "flex w-full justify-start cursor-pointer items-center rounded-md py-3 transition-colors";
const NAV_ICON_WRAP = "flex w-[20px] shrink-0 justify-center";
const NAV_LABEL = "overflow-hidden whitespace-nowrap text-left text-sm transition-opacity duration-200 flex-1";

interface NavRailProps {
  open: boolean;
  onSessionSelected?: () => void;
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
  { href: "/cron", labelKey: "nav.cron", icon: CronIcon },
  { href: "/mcp", labelKey: "extensions.mcpServers", icon: McpIcon },
  { href: "/cli-tools", labelKey: "nav.cliTools", icon: CliIcon },
  { href: "/bridge", labelKey: "nav.bridge", icon: BridgeIcon },
];

const toolHrefs = toolSubItems.map((i) => i.href);

export function NavRail({ open, onSessionSelected }: NavRailProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTranslation();

  const [toolsExpanded, setToolsExpanded] = useState(
    toolHrefs.some((r) => pathname === r || pathname.startsWith(r + "/")),
  );

  const isAgentsRoute = pathname === "/agents" || pathname.startsWith("/agents/");
  const isSettingsActive =
    pathname === "/settings" || pathname.startsWith("/settings/");
  const isToolsActive = toolHrefs.some(
    (r) => pathname === r || pathname.startsWith(r + "/"),
  );

  useEffect(() => {
    if (pathname === "/tools") {
      router.replace("/skills");
    }
  }, [pathname, router]);

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-r border-border/50 bg-sidebar transition-[width] duration-200",
        open ? "w-[240px]" : "w-0",
      )}
    >
      {open && (
        <>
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
            <span className="overflow-hidden whitespace-nowrap text-base font-semibold text-sidebar-foreground">
              Yi-One
            </span>
          </div>

          <nav className="flex shrink-0 flex-col gap-1 px-2 pt-2">
            <Button
              className={cn(
                NAV_BTN,
                "rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 border-0 shadow-none text-sm font-medium",
              )}
              onClick={() => {
                router.push("/chat");
                router.refresh();
              }}
            >
              <div className={NAV_ICON_WRAP}>
                <Plus size={20} weight="bold" />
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
                      ? "bg-primary/10 text-primary font-medium"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                  )}
                  onClick={() => {
                    if (item.href === "/agents") {
                      router.push("/agents");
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
                    <span className="shrink-0">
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

                  {item.href === "/tools" && (
                    <div
                      className={cn(
                        "ml-4 mt-1 flex flex-col gap-0.5 border-l border-border/50 pl-3 overflow-hidden transition-all duration-200",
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

          <SessionListSection onSessionSelected={onSessionSelected} />

          <div className="mx-3 border-t border-border/50" />

          <div className="flex flex-col gap-1 px-2 py-2">
            <UserPopover />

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
            </Button>
          </div>
        </>
      )}
    </aside>
  );
}
