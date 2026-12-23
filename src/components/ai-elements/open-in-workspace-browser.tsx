"use client";

import { useContext, useSyncExternalStore } from "react";
import { SidebarSimple } from "@/components/ui/icon";
import { PanelContext } from "@/hooks/usePanel";
import { useTranslation } from "@/hooks/useTranslation";
import { parseBrowserUrl } from "@/lib/workspace/browser-url";

// The preload bridge is fixed for the lifetime of the renderer.
const subscribe = () => () => {};
const browserAvailable = () => typeof window !== "undefined" && !!window.electronAPI?.browser;

export function OpenInWorkspaceBrowser({ href }: { href: string }) {
  const panel = useContext(PanelContext);
  const available = useSyncExternalStore(subscribe, browserAvailable, () => false);
  const { t } = useTranslation();
  if (!available || !panel) return null;
  const url = parseBrowserUrl(href);
  if (!url || url.origin === window.location.origin) return null;
  const { rightWorkspace, sessionId } = panel;
  const label = t("workspace.browserOpenRight");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="ml-0.5 inline-flex size-5 cursor-pointer items-center justify-center rounded align-text-bottom text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      onClick={() => {
        if (rightWorkspace.sessionId !== sessionId) return;
        rightWorkspace.createTab("browser", { url: url.href });
        rightWorkspace.openWorkspace();
      }}
    >
      <SidebarSimple size={14} mirrored aria-hidden />
    </button>
  );
}
