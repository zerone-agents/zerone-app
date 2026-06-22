import { getDb } from '@/lib/db/connection';
import { getAllScenes, clearScenes, upsertScene, type DbScene } from '@/lib/db/scenes';
import type { RemoteScene } from '@/types';

export interface CachedScene {
  id: string;
  title: string;
  titleEn: string;
  prompt: string;
  promptEn: string;
  agent: string;
  enabled: boolean;
}

let memoryCache: CachedScene[] | null = null;

function toNow(): string {
  return new Date().toISOString().replace('T', ' ').split('.')[0];
}

function dbSceneToCached(row: DbScene): CachedScene {
  return {
    id: row.id,
    title: row.title,
    titleEn: row.title_en,
    prompt: row.prompt,
    promptEn: row.prompt_en,
    agent: row.agent,
    enabled: row.enabled === 1,
  };
}

export function getCachedScenes(): CachedScene[] {
  if (memoryCache) return memoryCache;
  const rows = getAllScenes();
  memoryCache = rows.map(dbSceneToCached);
  return memoryCache;
}

export function clearScenesCache(): void {
  memoryCache = null;
}

/**
 * Replace the entire scenes cache with the given remote scenes.
 * Transactional clear + insert. Server-only (writes to SQLite).
 */
export function replaceScenes(scenes: RemoteScene[]): void {
  const syncedAt = toNow();
  const db = getDb();

  db.transaction(() => {
    clearScenes();
    scenes.forEach((scene, index) => {
      upsertScene({
        id: String(scene.id),
        title: scene.title || '',
        title_en: scene.titleEn || '',
        prompt: scene.prompt || '',
        prompt_en: scene.promptEn || '',
        agent: scene.agent || '',
        enabled: scene.enabled === false ? 0 : 1,
        sort_order: index,
        synced_at: syncedAt,
      });
    });
  })();

  memoryCache = null;
}
