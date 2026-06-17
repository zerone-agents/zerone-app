import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const memoryFootprintsSource: MigrationStep = {
  name: 'memory-footprints-source',
  migrate(db: Database.Database): void {
    const column = db.prepare(
      "SELECT 1 FROM pragma_table_info('memory_footprints') WHERE name = 'source'"
    ).get();
    if (column) return;
    db.exec(`ALTER TABLE memory_footprints ADD COLUMN source TEXT`);
  },
};
