import { BrowserWindow, ipcMain } from 'electron';
import type { CronStorage } from '../../../open-agent-sdk-typescript/src/cron/storage';
import type { CronTask } from '../../../open-agent-sdk-typescript/src/cron/types';

type CreateCronTaskParams = Omit<CronTask, 'id' | 'createdAt'>;

function notifyChanged(): void {
  const [window] = BrowserWindow?.getAllWindows?.() ?? [];
  window?.webContents.send('cron:changed');
}

export function registerCronIpcHandlers(storage: CronStorage): void {
  ipcMain.handle('cron:create', async (_event, params: CreateCronTaskParams) => {
    console.log('[cron] IPC cron:create —', params.cron, params.recurring ? 'recurring' : 'one-shot', params.prompt ? `"${params.prompt.slice(0, 60)}"` : '');
    const id = await storage.add(params);
    notifyChanged();
    console.log('[cron] IPC cron:create — created task', id);
    return id;
  });

  ipcMain.handle('cron:delete', async (_event, id: string) => {
    console.log('[cron] IPC cron:delete —', id);
    await storage.remove([id]);
    notifyChanged();
  });

  ipcMain.handle('cron:list', async () => {
    const tasks = await storage.load();
    console.log('[cron] IPC cron:list —', tasks.length, 'task(s)');
    return tasks;
  });
}
