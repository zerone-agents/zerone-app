import { MagnifyingGlass, Plus, FolderOpen } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { TranslationKey } from "@/i18n";

interface ChatListHeaderProps {
  creatingChat: boolean;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onNewChat: () => void;
  onOpenFolder: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export function ChatListHeader({
  creatingChat,
  searchQuery,
  onSearchChange,
  onNewChat,
  onOpenFolder,
  t,
}: ChatListHeaderProps) {
  return (
    <>
      <div className="flex items-center gap-2 px-3 pb-2">
        <Button
          variant="outline"
          size="sm"
          className="flex-1 justify-center gap-1.5 h-8 text-xs"
          disabled={creatingChat}
          onClick={onNewChat}
        >
          <Plus size={14} />
          {t('chatList.newConversation')}
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="icon-sm"
              className="h-8 w-8 shrink-0"
              onClick={onOpenFolder}
            >
              <FolderOpen size={14} />
              <span className="sr-only">{t('chatList.addProjectFolder')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('chatList.addProjectFolder')}</TooltipContent>
        </Tooltip>
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <MagnifyingGlass
            size={12}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            placeholder={t('chatList.searchSessions')}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="h-8 pl-7 text-xs"
          />
        </div>
      </div>
    </>
  );
}
