import { MagnifyingGlass, List, SquaresFour } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { TranslationKey } from "@/i18n";

interface ChatListHeaderProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  groupByProject?: boolean;
  onToggleGroupByProject?: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export function ChatListHeader({
  searchQuery,
  onSearchChange,
  groupByProject,
  onToggleGroupByProject,
  t,
}: ChatListHeaderProps) {
  return (
    <div className="px-3 pb-2">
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
            className="h-8 pl-7 text-xs"
          />
        </div>
        {onToggleGroupByProject && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onToggleGroupByProject}
                className="h-8 w-8 shrink-0"
              >
                {groupByProject ? (
                  <SquaresFour size={16} className="text-primary" />
                ) : (
                  <List size={16} />
                )}
                <span className="sr-only">
                  {groupByProject ? "分组会话" : "平铺会话"}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {groupByProject ? "切换为平铺会话" : "切换为分组会话"}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
