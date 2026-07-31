import { MagnifyingGlass } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import type { TranslationKey } from "@/i18n";

interface ChatListHeaderProps {
  onOpenSearch: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export function ChatListHeader({
  onOpenSearch,
  t,
}: ChatListHeaderProps) {
  return (
    <div className="px-3 pt-1.5 pb-3">
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          onClick={onOpenSearch}
          className="relative flex h-7 flex-1 items-center rounded-md border bg-transparent px-2.5 text-xs text-muted-foreground hover:bg-accent"
        >
          <MagnifyingGlass
            size={12}
            className="mr-2 shrink-0 text-muted-foreground"
          />
          <span className="truncate">{t('chatList.searchSessions')}</span>
          <kbd className="ml-auto text-[10px] text-muted-foreground">⌘K</kbd>
        </Button>
      </div>
    </div>
  );
}
