import type { DreamScores } from './dream-types';

export const SCORING_WEIGHTS = {
  relevance: 0.35,
  accuracy: 0.25,
  uniqueness: 0.20,
  conciseness: 0.20,
} as const;

export function calculateCompositeScore(scores: DreamScores): number {
  const weighted =
    scores.relevance * SCORING_WEIGHTS.relevance +
    scores.accuracy * SCORING_WEIGHTS.accuracy +
    scores.uniqueness * SCORING_WEIGHTS.uniqueness +
    scores.conciseness * SCORING_WEIGHTS.conciseness;
  return Math.round(weighted * 10) / 10;
}

export function getScoreLabel(score: number): 'high' | 'medium' | 'low' {
  if (score >= 7) return 'high';
  if (score >= 4) return 'medium';
  return 'low';
}

export function getScoreEmoji(score: number): string {
  if (score >= 7) return '🟢';
  if (score >= 4) return '🟡';
  return '🔴';
}

export function formatScore(score: number): string {
  return `${getScoreEmoji(score)} ${score.toFixed(1)}`;
}
