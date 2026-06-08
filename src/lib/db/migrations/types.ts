import type Database from 'better-sqlite3';

export interface MigrationStep {
  name: string;
  migrate(db: Database.Database): void;
}

export class MigrationError extends Error {
  constructor(public stepName: string, public cause: unknown) {
    super(`Migration failed at step "${stepName}": ${cause}`);
  }
}
