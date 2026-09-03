import { formatMemoryImportanceProjection } from './importance';

export function memoryUpdatedDate(updatedAt: string): string | null {
  const match = updatedAt.match(/^(\d{4}-\d{2}-\d{2})/);
  return match?.[1] ?? null;
}

export function formatMemoryRecordProjection(
  content: string,
  importance: number,
  updatedAt: string,
  locale: 'en' | 'zh' = 'en',
): string {
  const date = memoryUpdatedDate(updatedAt);
  const updated = date ? (locale === 'zh' ? `［更新于：${date}］` : `[Updated: ${date}]`) : '';
  return [content, formatMemoryImportanceProjection(importance, locale), updated].filter(Boolean).join(' ');
}
