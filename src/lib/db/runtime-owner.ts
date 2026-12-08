/** The nonce keeps SDK lease identities unique; the PID permits conservative crash detection. */
export function runtimeOwner(identity: string): string {
  return `process:${process.pid}:${identity}`;
}

/** Only ESRCH proves death. Unknown formats, PID reuse and permission errors remain lease-protected. */
export function isRuntimeOwnerDead(owner: string): boolean {
  const match = /^(?:process:(\d+):|(?:chat|compact)-(\d+)$)/.exec(owner);
  const pid = Number(match?.[1] ?? match?.[2]);
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2_147_483_647) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
