export function isFinalizedStreamGeneration(
  startedAt: number,
  finalizedStartedAt: number | null,
): boolean {
  return finalizedStartedAt !== null && startedAt === finalizedStartedAt;
}
