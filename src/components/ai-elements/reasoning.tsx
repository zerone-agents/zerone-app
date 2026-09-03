"use client";

import type { ComponentProps, ReactNode } from "react";

import {
  Collapsible,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { MarkdownContent } from "@/components/ui/markdown-content";
import { Brain, CaretRight } from "@phosphor-icons/react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useTranslation } from "@/hooks/useTranslation";
import { Shimmer } from "./shimmer";
import { ControlledWorkDetailView, useWorkDetailTrigger } from "@/components/chat/WorkDetailView";

interface ReasoningContextValue {
  detailId: string;
  isStreaming: boolean;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
}

const ReasoningContext = createContext<ReasoningContextValue | null>(null);

export const useReasoning = () => {
  const context = useContext(ReasoningContext);
  if (!context) {
    throw new Error("Reasoning components must be used within Reasoning");
  }
  return context;
};

export type ReasoningProps = ComponentProps<typeof Collapsible> & {
  isStreaming?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

const AUTO_CLOSE_DELAY = 1000;

export const Reasoning = memo(
  ({
    className,
    isStreaming = false,
    open,
    defaultOpen,
    onOpenChange,
    children,
    ...props
  }: ReasoningProps) => {
    const detail = useWorkDetailTrigger();
    const isOpen = open ?? detail.isOpen;
    const setIsOpen = useCallback((nextOpen: boolean) => {
      if (nextOpen) detail.open();
      else detail.close();
      onOpenChange?.(nextOpen);
    }, [detail, onOpenChange]);

    const hasEverStreamedRef = useRef(isStreaming);
    const [hasAutoClosed, setHasAutoClosed] = useState(false);

    useEffect(() => {
      if (defaultOpen) detail.open();
    }, [defaultOpen, detail]);

    // Auto-close when streaming ends (once only, and only if it ever streamed)
    useEffect(() => {
      if (
        hasEverStreamedRef.current &&
        !isStreaming &&
        isOpen &&
        !hasAutoClosed
      ) {
        const timer = setTimeout(() => {
          setIsOpen(false);
          setHasAutoClosed(true);
        }, AUTO_CLOSE_DELAY);

        return () => clearTimeout(timer);
      }
    }, [isStreaming, isOpen, setIsOpen, hasAutoClosed]);

    const handleOpenChange = useCallback(
      (newOpen: boolean) => {
        setIsOpen(newOpen);
      },
      [setIsOpen]
    );

    const contextValue = useMemo(
      () => ({ detailId: detail.id, isOpen, isStreaming, setIsOpen }),
      [detail.id, isOpen, isStreaming, setIsOpen]
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <Collapsible
          className={cn("not-prose", className)}
          onOpenChange={handleOpenChange}
          open={isOpen}
          {...props}
        >
          {children}
        </Collapsible>
      </ReasoningContext.Provider>
    );
  }
);

export type ReasoningTriggerProps = ComponentProps<
  typeof CollapsibleTrigger
> & {
  getThinkingMessage?: (isStreaming: boolean) => ReactNode;
};

export const ReasoningTrigger = memo(
  ({
    className,
    children,
    getThinkingMessage,
    ...props
  }: ReasoningTriggerProps) => {
    const { t } = useTranslation();
    const { isStreaming, isOpen } = useReasoning();

    const defaultGetThinkingMessage = (streaming: boolean) => {
      if (streaming) {
        return <Shimmer>{t("reasoning.thinking")}</Shimmer>;
      }
      return <p>{t("reasoning.thought")}</p>;
    };

    const resolvedGetThinkingMessage = getThinkingMessage ?? defaultGetThinkingMessage;

    return (
      <CollapsibleTrigger
        className={cn(
          "group/reasoning-trigger inline-flex cursor-pointer items-center gap-2 py-1 text-muted-foreground text-sm transition-colors hover:text-foreground",
          className
        )}
        {...props}
      >
        {children ?? (
          <>
            <Brain className="size-4" />
            {resolvedGetThinkingMessage(isStreaming)}
            <CaretRight
              className={cn(
                "size-4 opacity-0 transition-[transform,opacity] group-hover/reasoning-trigger:opacity-100",
                isOpen ? "rotate-90" : "rotate-0"
              )}
            />
          </>
        )}
      </CollapsibleTrigger>
    );
  }
);

export type ReasoningContentProps = {
  children: string;
  className?: string;
};

export const ReasoningContent = memo(
  ({ className, children }: ReasoningContentProps) => {
    const { t } = useTranslation();
    const { detailId, isStreaming } = useReasoning();
    return (
      <ControlledWorkDetailView
        detailId={detailId}
        title={<span className="flex items-center gap-2 text-muted-foreground"><Brain className="size-4" />{t('reasoning.thought')}</span>}
        isStreaming={isStreaming}
        contentClassName={cn("text-sm text-foreground outline-none", className)}
      >
        <MarkdownContent variant="full" animated={false}>{children}</MarkdownContent>
      </ControlledWorkDetailView>
    );
  }
);

Reasoning.displayName = "Reasoning";
ReasoningTrigger.displayName = "ReasoningTrigger";
ReasoningContent.displayName = "ReasoningContent";
