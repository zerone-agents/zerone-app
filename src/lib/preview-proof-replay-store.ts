import type Database from 'better-sqlite3';

/** Atomic across connections to the same database. Scope must identify one server launch. */
export class SqlitePreviewProofStore {
  private readonly claimTransaction: (nonce: string, expiresAt: number, now: number) => boolean;

  constructor(db: Database.Database, scope: string) {
    if (!scope) throw new Error('Missing preview proof scope');
    db.exec(`
      CREATE TABLE IF NOT EXISTS preview_proof_clock (id INTEGER PRIMARY KEY CHECK (id = 1), latest_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS preview_proof_nonce (
        scope TEXT NOT NULL, nonce TEXT NOT NULL, expires_ms INTEGER NOT NULL,
        PRIMARY KEY (scope, nonce)
      );
      CREATE INDEX IF NOT EXISTS preview_proof_nonce_expiry ON preview_proof_nonce(expires_ms);
    `);
    const getClock = db.prepare('SELECT latest_ms FROM preview_proof_clock WHERE id = 1');
    const setClock = db.prepare('INSERT INTO preview_proof_clock (id, latest_ms) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET latest_ms = excluded.latest_ms');
    const clearExpired = db.prepare('DELETE FROM preview_proof_nonce WHERE expires_ms < ?');
    const count = db.prepare('SELECT COUNT(*) AS count FROM preview_proof_nonce');
    const insert = db.prepare('INSERT OR IGNORE INTO preview_proof_nonce (scope, nonce, expires_ms) VALUES (?, ?, ?)');
    this.claimTransaction = db.transaction((nonce: string, expiresAt: number, now: number) => {
      const previous = getClock.get() as { latest_ms: number } | undefined;
      if (previous && now < previous.latest_ms) return false;
      setClock.run(now);
      clearExpired.run(now);
      if ((count.get() as { count: number }).count >= 10000) return false;
      return insert.run(scope, nonce, expiresAt).changes === 1;
    }).immediate;
  }

  claim(nonce: string, expiresAt: number, now: number): boolean {
    if (!nonce || !Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) || expiresAt < now) return false;
    return this.claimTransaction(nonce, expiresAt, now);
  }
}
