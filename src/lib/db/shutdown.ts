/** Only a settled writer set permits closing the shared connection before exit. */
export async function settleBeforeShutdown(
  settle: () => Promise<void>,
  close: () => void,
  timeoutMs = 10_000,
): Promise<'settled' | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      Promise.resolve().then(settle).then(() => 'settled' as const),
      new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs); }),
    ]);
    if (result === 'settled') close();
    return result;
  } finally {
    clearTimeout(timer);
  }
}
