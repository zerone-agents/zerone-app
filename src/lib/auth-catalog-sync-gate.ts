import type { AuthState } from '@/types';

export type AuthCatalogSyncDecision =
  | { kind: 'stop' }
  | { kind: 'ready' }
  | { kind: 'ignore' }
  | { kind: 'sync'; userId: string; generation: number };

export class AuthCatalogSyncGate {
  private generation = 0;
  private syncedUserId: string | null = null;
  private syncingUserId: string | null = null;

  apply(state: AuthState): AuthCatalogSyncDecision {
    if (state.status !== 'authenticated') {
      this.generation += 1;
      this.syncedUserId = null;
      this.syncingUserId = null;
      return { kind: 'stop' };
    }

    const userId = state.user.id;
    if (this.syncedUserId === userId) return { kind: 'ready' };
    if (this.syncingUserId === userId) return { kind: 'ignore' };

    this.generation += 1;
    this.syncingUserId = userId;
    return { kind: 'sync', userId, generation: this.generation };
  }

  complete(userId: string, generation: number, synced: boolean): boolean {
    if (this.generation !== generation || this.syncingUserId !== userId) return false;
    this.syncingUserId = null;
    if (synced) this.syncedUserId = userId;
    return true;
  }
}
