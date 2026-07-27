export const MEMORY_IMPORTANCE_VALUES = [25, 50, 75, 100] as const;

export type MemoryImportance = (typeof MEMORY_IMPORTANCE_VALUES)[number];
export type MemoryImportanceLevel = 'low' | 'medium' | 'high' | 'never_forget';

const LEVEL_TO_VALUE: Record<MemoryImportanceLevel, MemoryImportance> = {
  low: 25,
  medium: 50,
  high: 75,
  never_forget: 100,
};

const LEVEL_TO_PROJECTION_LABEL: Record<'en' | 'zh', Record<MemoryImportanceLevel, string>> = {
  en: {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    never_forget: 'Never Forget',
  },
  zh: {
    low: '低',
    medium: '中',
    high: '高',
    never_forget: '勿忘',
  },
};

export function isMemoryImportance(value: unknown): value is MemoryImportance {
  return typeof value === 'number' && MEMORY_IMPORTANCE_VALUES.includes(value as MemoryImportance);
}

export function memoryImportanceValue(level: MemoryImportanceLevel): MemoryImportance {
  return LEVEL_TO_VALUE[level];
}

export function memoryImportanceLevel(value: number): MemoryImportanceLevel {
  if (value <= 37) return 'low';
  if (value <= 62) return 'medium';
  if (value <= 87) return 'high';
  return 'never_forget';
}

export function normalizeMemoryImportance(value: number): MemoryImportance {
  return memoryImportanceValue(memoryImportanceLevel(value));
}

export function formatMemoryImportanceProjection(value: number, locale: 'en' | 'zh' = 'en'): string {
  const label = LEVEL_TO_PROJECTION_LABEL[locale][memoryImportanceLevel(value)];
  return locale === 'zh' ? `（重要度：${label}）` : `(Importance: ${label})`;
}
