// Serialize writes so rapid navigation/toggles cannot persist an older state last.
let pendingWrite: Promise<void> = Promise.resolve();

export function persistNavigationSettings(settings: Record<string, string>): Promise<void> {
  pendingWrite = pendingWrite.catch(() => {}).then(async () => {
    const response = await fetch('/api/settings/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings }),
      keepalive: true,
    });
    if (!response.ok) throw new Error('Failed to persist navigation state');
  });
  return pendingWrite;
}

export async function flushNavigationSettings(): Promise<void> {
  await pendingWrite.catch(() => {});
}
