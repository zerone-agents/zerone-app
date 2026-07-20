"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/hooks/useTranslation";

interface InstallSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  skillName: string;
  isUpdate: boolean;
  onConfirm: () => void;
}

export function InstallSkillDialog({
  open,
  onOpenChange,
  skillName,
  isUpdate,
  onConfirm,
}: InstallSkillDialogProps) {
  const { t } = useTranslation();
  const prompt = !isUpdate && skillName === "skill-market"
    ? t("skills.installSkillMarketPrompt")
    : isUpdate
      ? t("skills.updatePrompt", { name: skillName })
      : t("skills.installPrompt", { name: skillName });

  const handleConfirm = () => {
    onConfirm();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isUpdate ? t("skills.updateSkill") : t("skills.installSkill")}
          </DialogTitle>
          <DialogDescription>
            {isUpdate
              ? t("skills.updateSkillDesc", { name: skillName })
              : t("skills.installSkillDesc", { name: skillName })}
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md bg-muted p-3">
          <p className="text-sm font-mono">{prompt}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleConfirm}>
            {isUpdate ? t("skills.update") : t("skills.install")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
