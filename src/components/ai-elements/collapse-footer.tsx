"use client";

import { type ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CaretUp } from "@phosphor-icons/react";

import { useTranslation } from "@/hooks/useTranslation";

export type CollapseFooterProps = ComponentProps<"button"> & {
  onCollapse: () => void;
};

export const CollapseFooter = ({
  className,
  onCollapse,
  ...props
}: CollapseFooterProps) => {
  const { t } = useTranslation();

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onCollapse}
      className={cn(
        "group flex h-auto w-full items-center justify-center gap-1.5 rounded-[4px] py-1",
        "text-xs text-muted-foreground transition-colors hover:text-foreground",
        className
      )}
      {...props}
    >
      <span className="h-px flex-1 bg-border/60 group-hover:bg-border transition-colors" />
      <CaretUp className="size-3" />
      <span>{t("common.collapse")}</span>
      <span className="h-px flex-1 bg-border/60 group-hover:bg-border transition-colors" />
    </Button>
  );
};
