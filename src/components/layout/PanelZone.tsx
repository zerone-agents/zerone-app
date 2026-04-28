"use client";

import { useEffect, useState } from "react";
import { usePanel } from "@/hooks/usePanel";
import { PreviewPanel } from "./panels/PreviewPanel";

export function PanelZone() {
  const { previewOpen, previewFile } = usePanel();

  const visible = previewOpen && !!previewFile;

  const [containerVisible, setContainerVisible] = useState(visible);
  useEffect(() => {
    if (visible) {
      const timer = setTimeout(() => setContainerVisible(true), 0);
      return () => clearTimeout(timer);
    } else {
      const timer = setTimeout(() => setContainerVisible(false), 200);
      return () => clearTimeout(timer);
    }
  }, [visible]);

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
    <div className="flex h-full border-l border-border/40 overflow-hidden">
      {animPreviewFile && <PreviewPanel open={previewOpen && !!previewFile} />}
    </div>
  );
}
