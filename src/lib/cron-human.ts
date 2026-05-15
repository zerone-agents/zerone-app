import { parseCronExpression } from './cron-parser';

const DAY_KEYS = [
  'cron.day.0',
  'cron.day.1',
  'cron.day.2',
  'cron.day.3',
  'cron.day.4',
  'cron.day.5',
  'cron.day.6',
] as const;

export type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

function formatLocalTime(minute: number, hour: number): string {
  const h = String(hour).padStart(2, '0');
  const m = String(minute).padStart(2, '0');
  return `${h}:${m}`;
}

function formatNextRunTime(ms: number, t: TranslateFn): string {
  const d = new Date(ms);
  return t('cron.dateFormat', {
    y: d.getFullYear(),
    m: String(d.getMonth() + 1).padStart(2, '0'),
    d: String(d.getDate()).padStart(2, '0'),
    h: String(d.getHours()).padStart(2, '0'),
    min: String(d.getMinutes()).padStart(2, '0'),
  });
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];

function arrEq(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

export function cronToHuman(cron: string, t?: TranslateFn): string {
  const tr: TranslateFn = t ?? ((_key: string, params?: Record<string, string | number>) => {
    const defaults: Record<string, string> = {
      'cron.schedule.everyMinute': 'Every minute',
      'cron.schedule.everyNMinutes': 'Every {n} minutes',
      'cron.schedule.everyHour': 'Every hour',
      'cron.schedule.everyHourAt': 'Every hour at :{minute}',
      'cron.schedule.everyNHours': 'Every {n} hours',
      'cron.schedule.everyNHoursAt': 'Every {n} hours at :{minute}',
      'cron.schedule.everyDayAt': 'Every day at {time}',
      'cron.schedule.everyDayNameAt': 'Every {day} at {time}',
      'cron.schedule.weekdaysAt': 'Weekdays at {time}',
      'cron.schedule.multiDaysAt': 'Every {days} at {time}',
      'cron.day.0': 'Sun', 'cron.day.1': 'Mon', 'cron.day.2': 'Tue',
      'cron.day.3': 'Wed', 'cron.day.4': 'Thu', 'cron.day.5': 'Fri', 'cron.day.6': 'Sat',
    };
    let text = defaults[_key] ?? _key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
      }
    }
    return text;
  });

  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts as [string, string, string, string, string];

  const everyMinMatch = minute.match(/^\*\/(\d+)$/);
  if (everyMinMatch && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    const n = parseInt(everyMinMatch[1]!, 10);
    return n === 1
      ? tr('cron.schedule.everyMinute')
      : tr('cron.schedule.everyNMinutes', { n });
  }

  if (/^\d+$/.test(minute) && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    const m = parseInt(minute, 10);
    return m === 0
      ? tr('cron.schedule.everyHour')
      : tr('cron.schedule.everyHourAt', { minute: String(m).padStart(2, '0') });
  }

  const everyHourMatch = hour.match(/^\*\/(\d+)$/);
  if (/^\d+$/.test(minute) && everyHourMatch && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    const n = parseInt(everyHourMatch[1]!, 10);
    const m = parseInt(minute, 10);
    if (m === 0) {
      return n === 1
        ? tr('cron.schedule.everyHour')
        : tr('cron.schedule.everyNHours', { n });
    }
    return n === 1
      ? tr('cron.schedule.everyHourAt', { minute: String(m).padStart(2, '0') })
      : tr('cron.schedule.everyNHoursAt', { n, minute: String(m).padStart(2, '0') });
  }

  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return cron;

  const m = parseInt(minute, 10);
  const h = parseInt(hour, 10);
  const time = formatLocalTime(m, h);

  if (dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return tr('cron.schedule.everyDayAt', { time });
  }

  if (dayOfMonth !== '*' || month !== '*') return cron;

  if (/^\d$/.test(dayOfWeek)) {
    const dayIndex = parseInt(dayOfWeek, 10) % 7;
    const day = tr(DAY_KEYS[dayIndex]!);
    return tr('cron.schedule.everyDayNameAt', { day, time });
  }

  if (dayOfWeek === '1-5') {
    return tr('cron.schedule.weekdaysAt', { time });
  }

  const fields = parseCronExpression(cron);
  if (!fields || fields.dayOfMonth.length !== 31 || fields.month.length !== 12) return cron;

  const dow = fields.dayOfWeek;
  if (arrEq(dow, ALL_DAYS)) {
    return tr('cron.schedule.everyDayAt', { time });
  }
  if (arrEq(dow, WEEKDAYS)) {
    return tr('cron.schedule.weekdaysAt', { time });
  }
  if (dow.length === 1) {
    const day = tr(DAY_KEYS[dow[0] % 7]!);
    return tr('cron.schedule.everyDayNameAt', { day, time });
  }
  if (dow.length > 1 && dow.length < 7) {
    const dayNames = dow.map(d => tr(DAY_KEYS[d % 7]!));
    const days = dayNames.join(tr('cron.schedule.daySeparator'));
    return tr('cron.schedule.multiDaysAt', { days, time });
  }

  return cron;
}

export { formatNextRunTime };
