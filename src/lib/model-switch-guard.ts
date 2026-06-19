export function isContextOverflowRisk(
  usedTokens: number | undefined | null,
  targetContextWindow: number | undefined | null,
  bufferTokens = 20_000,
): boolean {
  if (usedTokens == null || targetContextWindow == null) return false;
  return usedTokens + bufferTokens > targetContextWindow;
}
