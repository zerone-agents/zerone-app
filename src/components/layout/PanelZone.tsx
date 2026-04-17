"use client";

import { useEffect, useState } from "react";
import { usePanel } from "@/hooks/usePanel";
import { PreviewPanel } from "./panels/PreviewPanel";
import { FileTreePanel } from "./panels/FileTreePanel";

export function PanelZone() {
  const { previewOpen, previewFile, fileTreeOpen } = usePanel();

  const anyOpen = (previewOpen && !!previewFile) || fileTreeOpen;

  const [containerVisible, setContainerVisible] = useState(anyOpen);
  useEffect(() => {
    if (anyOpen) {
      const timer = setTimeout(() => setContainerVisible(true), 0);
      return () => clearTimeout(timer);
    } else {
      const timer = setTimeout(() => setContainerVisible(false), 200);
      return () => clearTimeout(timer);
    }
  }, [anyOpen]);

  const [animPreviewFile, setAnimPreviewFile] = useState<string | null>(null);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (previewFile) {
      setAnimPreviewFile(previewFile);
    } else {
      const timer = setTimeout(() => setAnimPreviewFile(null), 200);
      return () => clearTimeout(timer);
    }
  }, [previewFile]);
  /* eslint-enable react-hooks/set-state-in-effect */

  if (!containerVisible) return null;

  return (
    <div className="flex h-full shrink-0 border-l border-border/40 overflow-hidden">
      {animPreviewFile && <PreviewPanel open={previewOpen && !!previewFile} />}
      <FileTreePanel open={fileTreeOpen} />
    </div>
  );
}
