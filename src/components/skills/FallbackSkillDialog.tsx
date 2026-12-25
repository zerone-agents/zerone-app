"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SpinnerGap } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";

interface FallbackVersion {
  versionId: string;
  version: string | null;
  fileHash: string | null;
  createdAt: string;
  declarations: string[];
}

interface FallbackPreview {
  activeUsable: boolean;
  activeIssue: string | null;
  revision: number;
  fallbacks: FallbackVersion[];
}

interface FallbackSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  skillName: string;
  onConfirm: () => void;
}

export function FallbackSkillDialog({ open, onOpenChange, skillName, onConfirm }: FallbackSkillDialogProps) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<FallbackPreview | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open || !skillName) return;
    const controller = new AbortController();
    setPreview(null);
    setSelectedVersionId("");
    setFailed(false);
    setLoading(true);
    fetch(`/api/skills/${encodeURIComponent(skillName)}/fallback`, { signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error("fallback preview failed");
        const data = await res.json() as FallbackPreview;
        if (!Array.isArray(data.fallbacks)) throw new Error("invalid fallback preview");
        if (!controller.signal.aborted) {
          setPreview(data);
          setSelectedVersionId(data.fallbacks[0]?.versionId ?? "");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, skillName]);

  const handleConfirm = async () => {
    if (!preview || !selectedVersionId) return;
    setSubmitting(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skillName)}/fallback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: selectedVersionId, expectedRevision: preview.revision, pin: true }),
      });
      if (!res.ok) throw new Error("fallback failed");
      onConfirm();
      onOpenChange(false);
    } catch {
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("skills.fallbackSkill")}</DialogTitle>
          <DialogDescription>{t("skills.fallbackSkillDesc")}</DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-4">
            <SpinnerGap size={16} className="animate-spin text-muted-foreground" />
          </div>
        ) : failed ? (
          <p role="alert" className="text-sm">{t("skills.fallbackFailed")}</p>
        ) : preview ? (
          <div className="space-y-3">
            {!preview.activeUsable && (
              <p className="text-sm text-status-warning-foreground">{t("skills.fallbackMissingActive")}</p>
            )}
            {preview.fallbacks.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("skills.fallbackNoVersions")}</p>
            ) : (
              <div className="space-y-1 max-h-64 overflow-y-auto" role="radiogroup">
                {preview.fallbacks.map(version => (
                  <Button
                    key={version.versionId}
                    type="button"
                    variant="outline"
                    role="radio"
                    aria-checked={selectedVersionId === version.versionId}
                    onClick={() => setSelectedVersionId(version.versionId)}
                    className={cn(
                      "w-full h-auto rounded-md border px-3 py-2 text-left text-sm transition-colors justify-start",
                      selectedVersionId === version.versionId
                        ? "border-primary bg-accent"
                        : "border-border hover:bg-accent/50",
                    )}
                  >
                    <span className="font-medium block">
                      {version.version
                        ? t("skills.fallbackVersionLabel", { version: version.version })
                        : t("skills.fallbackUnknownVersion")}
                    </span>
                    <span className="text-xs text-muted-foreground block break-all">
                      {version.fileHash || version.versionId}
                    </span>
                    {version.declarations.length > 0 && (
                      <span className="text-xs text-muted-foreground block">
                        {t("skills.uninstallDeclarations", { declarations: version.declarations.join(", ") })}
                      </span>
                    )}
                  </Button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={submitting || !preview || !selectedVersionId}
          >
            {submitting ? (
              <>
                <SpinnerGap size={14} className="animate-spin mr-1.5" />
                {t("common.loading")}
              </>
            ) : t("skills.fallbackButton")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
