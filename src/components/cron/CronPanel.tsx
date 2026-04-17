'use client';

import { useState } from 'react';
import { ArrowClockwise, Plus, X } from '@/components/ui/icon';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useCronTasks } from '@/hooks/useCronTasks';
import { useTranslation } from '@/hooks/useTranslation';
import { CronTaskList } from './CronTaskList';
import { CronEmptyState } from './CronEmptyState';
import { CronTaskCreate } from './CronTaskCreate';
import type { CreateCronTaskParams } from '@/types';

interface CronPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CronPanel({ open, onOpenChange }: CronPanelProps) {
  const { t } = useTranslation();
  const { tasks, loading, load, remove, create } = useCronTasks(open);
  const [showCreate, setShowCreate] = useState(false);

  const handleDelete = async (id: string) => {
    await remove(id);
  };

  const handleCreateClick = () => {
    setShowCreate(true);
  };

  const handleCreateBack = () => {
    setShowCreate(false);
  };

  const handleCreateSubmit = async (params: CreateCronTaskParams) => {
    await create(params);
    setShowCreate(false);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} className="w-[360px] sm:max-w-[360px] p-0">
        <SheetHeader className="flex flex-row items-center justify-between border-b px-4 py-3">
          <SheetTitle className="text-sm">
            {showCreate ? t('cron.createTitle') : t('cron.panelTitle')}
          </SheetTitle>
          <div className="flex items-center gap-1">
            {!showCreate && (
              <>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={load}
                >
                  <ArrowClockwise size={16} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={handleCreateClick}
                >
                  <Plus size={16} />
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onOpenChange(false)}
            >
              <X size={16} />
            </Button>
          </div>
        </SheetHeader>

        <div className="flex flex-1 flex-col overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
              {t('common.loading')}
            </div>
          ) : showCreate ? (
            <div className="flex flex-col gap-3 px-4 py-3">
              <Button
                variant="ghost"
                size="sm"
                className="self-start text-xs text-muted-foreground"
                onClick={handleCreateBack}
              >
                {t('cron.backToList')}
              </Button>
              <CronTaskCreate
                onSubmit={handleCreateSubmit}
                onCancel={handleCreateBack}
              />
            </div>
          ) : tasks.length === 0 ? (
            <CronEmptyState onCreateClick={handleCreateClick} />
          ) : (
            <CronTaskList tasks={tasks} onDelete={handleDelete} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
