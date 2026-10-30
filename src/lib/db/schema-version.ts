import type Database from 'better-sqlite3';

export const CANONICAL_SCHEMA_VERSION = 1006;

export function getSchemaVersion(db: Database.Database): number {
  return db.pragma('user_version', { simple: true }) as number;
}

export function setSchemaVersion(db: Database.Database, version: number): void {
  db.pragma(`user_version = ${version}`);
}
