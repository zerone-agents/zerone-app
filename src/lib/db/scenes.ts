import { getDb } from './connection';

export interface DbScene {
  id: string;
  title: string;
  title_en: string;
  prompt: string;
  prompt_en: string;
  agent: string;
  enabled: number;
  sort_order: number;
  synced_at: string;
}

export function getAllScenes(): DbScene[] {
  const db = getDb();
  return db.prepare('SELECT * FROM scenes ORDER BY sort_order ASC, id ASC').all() as DbScene[];
}

export function clearScenes(): void {
  const db = getDb();
  db.prepare('DELETE FROM scenes').run();
}

export function upsertScene(data: {
  id: string;
  title?: string;
  title_en?: string;
  prompt?: string;
  prompt_en?: string;
  agent?: string;
  enabled?: number;
  sort_order?: number;
  synced_at: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO scenes (id, title, title_en, prompt, prompt_en, agent, enabled, sort_order, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       title_en = excluded.title_en,
       prompt = excluded.prompt,
       prompt_en = excluded.prompt_en,
       agent = excluded.agent,
       enabled = excluded.enabled,
       sort_order = excluded.sort_order,
       synced_at = excluded.synced_at`
  ).run(
    data.id,
    data.title || '',
    data.title_en || '',
    data.prompt || '',
    data.prompt_en || '',
    data.agent || '',
    data.enabled ?? 1,
    data.sort_order ?? 0,
    data.synced_at,
  );
}
