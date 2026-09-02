export function normalizeMemoryContent(value: string): string {
  return value.trim();
}

export function weightedMemoryLength(value: string): number {
  return Array.from(value).reduce(
    (total, character) => total + (/^[\x00-\x7F]$/.test(character) ? 1 : 2),
    0,
  );
}

export function totalWeightedMemoryLength(values: Iterable<string>): number {
  let total = 0;
  for (const value of values) total += weightedMemoryLength(value);
  return total;
}
