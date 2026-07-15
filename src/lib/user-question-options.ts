import type { UserQuestionOption } from '@/types';

export function normalizeUserQuestionOptions(value: unknown): UserQuestionOption[] | undefined {
  if (!Array.isArray(value)) return undefined;

  return value.flatMap((option) => {
    if (typeof option === 'string') return [{ label: option }];
    if (!option || typeof option !== 'object') return [];

    const candidate = option as Record<string, unknown>;
    if (typeof candidate.label !== 'string') return [];

    return [{
      label: candidate.label,
      ...(typeof candidate.description === 'string'
        ? { description: candidate.description }
        : {}),
    }];
  });
}
