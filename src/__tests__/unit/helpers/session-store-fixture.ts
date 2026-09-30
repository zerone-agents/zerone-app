import type Database from 'better-sqlite3';
import { createSQLiteSessionStore } from '../../../lib/session-store/sqlite-store';

/** Scoped env guard: production constructors cannot disable authorization. */
export function createTestSessionStore(db:Database.Database) {
  const previous=process.env.NODE_ENV;
  try {
    Object.defineProperty(process.env,'NODE_ENV',{value:'test',configurable:true,enumerable:true,writable:true});
    return createSQLiteSessionStore(db,{now:Date.now,authorization:'test-disabled',receiptRetentionMs:Infinity});
  } finally {
    if(previous===undefined) Reflect.deleteProperty(process.env,'NODE_ENV');
    else Object.defineProperty(process.env,'NODE_ENV',{value:previous,configurable:true,enumerable:true,writable:true});
  }
}
