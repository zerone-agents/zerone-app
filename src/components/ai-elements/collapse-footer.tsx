"use client";

import { useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CaretUp } from "@phosphor-icons/react";

import { useTranslation } from "@/hooks/useTranslation";

export type CollapseFooterProps = ComponentProps<"button"> & {
  onCollapse: () => void;
  floating?: boolean;
};

export const CollapseFooter = ({
  className,
  onCollapse,
  floating = false,
  ...props
}: CollapseFooterProps) => {
  const { t } = useTranslation();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [floatingStyle, setFloatingStyle] = useState<CSSProperties>();

  useLayoutEffect(() => {
    if (!floating || !buttonRef.current?.parentElement) {
      return;
    }

    const container = buttonRef.current.parentElement;
    const composer = document.querySelector('[data-chat-composer]');
    const updatePosition = () => {
      const rect = container.getBoundingClientRect();
      const composerTop = composer?.getBoundingClientRect().top;
      setFloatingStyle({
        bottom: composerTop ? Math.max(window.innerHeight - composerTop + 16, 16) : 16,
        left: Math.max(rect.left, 8),
        width: Math.min(rect.width, window.innerWidth - 16),
      });
    };

    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    observer.observe(container);
    if (composer) observer.observe(composer);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [floating]);

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onCollapse}
      ref={buttonRef}
      style={floating ? floatingStyle : undefined}
      className={cn(
        "group flex w-full items-center justify-center gap-1.5 rounded-none py-1 h-auto",
        "text-xs text-muted-foreground transition-colors hover:text-foreground",
        floating && "fixed z-20 bg-background/95 shadow-sm backdrop-blur-sm",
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
