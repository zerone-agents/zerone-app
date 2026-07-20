import { MagnifyingGlass } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import type { TranslationKey } from "@/i18n";

interface ChatListHeaderProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export function ChatListHeader({
  searchQuery,
  onSearchChange,
  t,
}: ChatListHeaderProps) {
  return (
    <div className="px-3 pt-1.5 pb-3">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <MagnifyingGlass
            size={12}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            placeholder={t('chatList.searchSessions')}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>
      </div>
    </div>
  );
}
