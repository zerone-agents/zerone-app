export function shouldShowMemoryInitialLoader(loading: boolean, recordCount: number): boolean {
  return loading && recordCount === 0;
}
