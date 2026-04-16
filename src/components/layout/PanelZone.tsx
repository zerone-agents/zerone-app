"use client";

import { useEffect, useState } from "react";
import { usePanel } from "@/hooks/usePanel";
import { PreviewPanel } from "./panels/PreviewPanel";
import { GitPanelContainer } from "./panels/GitPanel";
import { FileTreePanel } from "./panels/FileTreePanel";

export function PanelZone() {
  const { previewOpen, previewFile, gitPanelOpen, fileTreeOpen } = usePanel();

  const anyOpen = (previewOpen && !!previewFile) || gitPanelOpen || fileTreeOpen;

  const [containerVisible, setContainerVisible] = useState(anyOpen);
  useEffect(() => {
    if (anyOpen) {
      const timer = setTimeout(() => setContainerVisible(true), 0);
      return () => clearTimeout(timer);
    } else {
      const timer = setTimeout(() => setContainerVisible(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [anyOpen]);

  if (!containerVisible) return null;

  return (
    <div className="flex h-full shrink-0 border-l border-border/40 overflow-hidden">
      {previewOpen && previewFile && <PreviewPanel />}
      {gitPanelOpen && <GitPanelContainer />}
      <FileTreePanel open={fileTreeOpen} />
    </div>
  );
}
