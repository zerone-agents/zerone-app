'use client';

import { useState } from 'react';
import { Calendar as CalendarIcon, CaretLeft, CaretRight } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';

interface DatePickerProps {
  dates: string[];
  selectedDate: string | null;
  onSelect: (date: string) => void;
  onClear: () => void;
  placeholder: string;
}

export function DatePicker({ dates, selectedDate, onSelect, onClear, placeholder }: DatePickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(() => {
    if (dates.length > 0) {
      const latest = dates[0];
      const [year, month] = latest.split('/').map(Number);
      return new Date(year, month - 1, 1);
    }
    return new Date();
  });

  const monthNames = [
    t('cron.month.0'), t('cron.month.1'), t('cron.month.2'), t('cron.month.3'),
    t('cron.month.4'), t('cron.month.5'), t('cron.month.6'), t('cron.month.7'),
    t('cron.month.8'), t('cron.month.9'), t('cron.month.10'), t('cron.month.11'),
  ];

  const weekdayShort = [
    t('cron.weekdayShort.0'), t('cron.weekdayShort.1'), t('cron.weekdayShort.2'),
    t('cron.weekdayShort.3'), t('cron.weekdayShort.4'), t('cron.weekdayShort.5'),
    t('cron.weekdayShort.6'),
  ];

  const availableDates = new Set(dates);

  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const firstDayOfMonth = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const prevMonth = () => {
    setCurrentMonth(new Date(year, month - 1, 1));
  };

  const nextMonth = () => {
    setCurrentMonth(new Date(year, month + 1, 1));
  };

  const handleSelect = (day: number) => {
    const dateStr = `${year}/${String(month + 1).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
    onSelect(dateStr);
    setOpen(false);
  };

  const displayValue = selectedDate || placeholder;
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && dates.length > 0 && !selectedDate) {
      const [latestYear, latestMonth] = dates[0].split('/').map(Number);
      setCurrentMonth(new Date(latestYear, latestMonth - 1, 1));
    }
    setOpen(nextOpen);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="w-44 h-8 text-xs justify-between font-normal"
        >
          <span className="truncate">{displayValue}</span>
          <CalendarIcon size={14} className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3" align="end">
        {/* Calendar Header */}
        <div className="flex items-center justify-between mb-3">
          <Button variant="ghost" size="icon" onClick={prevMonth} className="h-7 w-7">
            <CaretLeft size={16} />
          </Button>
          <span className="text-sm font-medium">
            {monthNames[month]} {year}
          </span>
          <Button variant="ghost" size="icon" onClick={nextMonth} className="h-7 w-7">
            <CaretRight size={16} />
          </Button>
        </div>

        {/* Weekday Headers */}
        <div className="grid grid-cols-7 gap-0 mb-2">
          {weekdayShort.map((day, index) => (
            <div key={index} className="text-center text-[10px] text-muted-foreground py-1">
              {day}
            </div>
          ))}
        </div>

        {/* Calendar Days */}
        <div className="grid grid-cols-7 gap-1">
          {/* Empty cells for days before the 1st */}
          {Array.from({ length: firstDayOfMonth }).map((_, i) => (
            <div key={`empty-${i}`} className="h-7" />
          ))}
          
          {/* Days of the month */}
          {Array.from({ length: daysInMonth }).map((_, i) => {
            const day = i + 1;
            const dateStr = `${year}/${String(month + 1).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
            const hasData = availableDates.has(dateStr);
            const isSelected = dateStr === selectedDate;

            return (
              <button
                key={day}
                type="button"
                disabled={!hasData}
                onClick={() => handleSelect(day)}
                className={cn(
                  'h-7 w-7 text-xs rounded-md flex items-center justify-center transition-colors',
                  isSelected
                    ? 'bg-primary text-primary-foreground'
                    : hasData
                    ? 'bg-primary/10 text-primary font-medium hover:bg-primary/20 cursor-pointer'
                    : 'text-muted-foreground/40 cursor-not-allowed'
                )}
              >
                {day}
              </button>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex justify-between items-center mt-3 pt-2 border-t">
          <span className="text-[10px] text-muted-foreground">
            {t('cron.dateCount', { count: dates.length })}
          </span>
          <div className="flex items-center gap-1">
            {selectedDate && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 text-xs"
                onClick={() => {
                  onClear();
                  setOpen(false);
                }}
              >
                {placeholder}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="h-6 text-xs"
              onClick={() => {
                if (dates.length > 0) {
                  onSelect(dates[0]);
                  setOpen(false);
                }
              }}
            >
              {t('cron.latest')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
