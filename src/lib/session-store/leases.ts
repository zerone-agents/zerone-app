import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { WriteNotAuthorizedError, type AuthorizationContext } from '@zerone-agent/agent-sdk/store';
import type { LeaseGrant } from './types';

interface LeaseRow {epoch:number;owner_id:string|null;lease_token:string|null;expires_at_ms:number|null}
function row(db:Database.Database,root:string):LeaseRow|undefined {
  return db.prepare('SELECT * FROM sdk_root_leases WHERE root_session_id=?').get(root) as LeaseRow|undefined;
}
function expiry(ttl:number,now:number):number {
  if(!Number.isSafeInteger(ttl)||ttl<=0||!Number.isSafeInteger(now)||!Number.isSafeInteger(now+ttl)) throw new Error('invalid lease clock or TTL');
  return now+ttl;
}
export function assertRootAuthorization(db:Database.Database,root:string,auth:AuthorizationContext|undefined,now:number):void {
  const lease=row(db,root);
  if(!auth||!lease||lease.owner_id!==auth.ownerId||lease.epoch!==auth.epoch||lease.lease_token!==(auth.leaseToken??'')||lease.expires_at_ms===null||lease.expires_at_ms<=now) throw new WriteNotAuthorizedError('fencing: lease expired or identity mismatch');
}
export function assertLeaseInTransaction(db:Database.Database,grant:LeaseGrant,now:number):void {
  assertRootAuthorization(db,grant.rootSessionId,grant.auth,now);
}
export function acquireRootLease(db:Database.Database,root:string,owner:string,ttl:number,clock:()=>number):LeaseGrant {
  return db.transaction(()=>{
    const now=clock();
    const expiresAtMs=expiry(ttl,now);
    if(!root||!owner||!db.prepare('SELECT 1 FROM sdk_session_bindings WHERE session_id=? AND root_session_id=?').get(root,root)) throw new WriteNotAuthorizedError('fencing: root binding required');
    if(db.prepare('SELECT 1 FROM sdk_sessions WHERE session_id=? AND deleted_at IS NOT NULL').get(root)) throw new WriteNotAuthorizedError('fencing: deleted root');
    const previous=row(db,root);
    if(previous?.expires_at_ms!==null && previous?.expires_at_ms!==undefined && previous.expires_at_ms>now) throw new WriteNotAuthorizedError('fencing: root busy');
    const epoch=(previous?.epoch??0)+1;
    if(!Number.isSafeInteger(epoch)) throw new WriteNotAuthorizedError('fencing: epoch exhausted');
    const auth={ownerId:owner,epoch,leaseToken:randomUUID()};
    db.prepare(`INSERT INTO sdk_root_leases VALUES (?,?,?,?,?) ON CONFLICT(root_session_id) DO UPDATE SET
      epoch=excluded.epoch,owner_id=excluded.owner_id,lease_token=excluded.lease_token,expires_at_ms=excluded.expires_at_ms`).run(root,epoch,owner,auth.leaseToken,expiresAtMs);
    return {rootSessionId:root,auth,expiresAtMs};
  }).immediate();
}
export function renewRootLease(db:Database.Database,grant:LeaseGrant,ttl:number,clock:()=>number):LeaseGrant {
  return db.transaction(()=>{
    const now=clock();
    const expiresAtMs=expiry(ttl,now);
    assertLeaseInTransaction(db,grant,now);
    db.prepare('UPDATE sdk_root_leases SET expires_at_ms=? WHERE root_session_id=?').run(expiresAtMs,grant.rootSessionId);
    return {...structuredClone(grant),expiresAtMs};
  }).immediate();
}
export function releaseRootLease(db:Database.Database,grant:LeaseGrant):void {
  db.prepare(`UPDATE sdk_root_leases SET owner_id=NULL,lease_token=NULL,expires_at_ms=NULL
    WHERE root_session_id=? AND epoch=? AND owner_id=? AND lease_token=?`).run(grant.rootSessionId,grant.auth.epoch,grant.auth.ownerId,grant.auth.leaseToken??'');
}
