import test from 'node:test';
import Database from 'better-sqlite3';
import { runSessionStoreConformance, type AuthorizationContext, type P2TestContext, type PreparedOperation } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createSQLiteSessionStore } from '../../lib/session-store/sqlite-store';
import { advanceRecyclingWatermark, getCommitUpperBound } from '../../lib/session-store/receipts';

test('SQLite required-auth adapter passes SDK P2 conformance',async()=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');installSessionStoreSchema(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  let now=1000;
  const initial={ownerId:'conformance',epoch:1,leaseToken:'test-token'};
  let current:AuthorizationContext|null=initial;
  const base=createSQLiteSessionStore(db,{now:()=>now,authorization:'required',receiptRetentionMs:10});
  // SDK suite invents root IDs. Fixture provisions their host bindings/leases;
  // the actual adapter still checks required authorization in every transaction.
  const provision=(sid:string,p:PreparedOperation)=>{
    const root=('ownership' in p.payload?p.payload.ownership?.rootSessionId:undefined)??sid;
    if(!db.prepare('SELECT 1 FROM sdk_root_leases WHERE root_session_id=?').get(root)){
      db.prepare('INSERT INTO sdk_session_bindings VALUES (?,?,?)').run(root,`app-${root}`,root);
      db.prepare('INSERT INTO sdk_root_leases VALUES (?,?,?,?,?)').run(root,current?.epoch??0,current?.ownerId??null,current?current.leaseToken??'':null,current?now+10000:null);
    }
  };
  const store={...base,
    commit:async(sid:string,p:PreparedOperation,opts?:{auth?:AuthorizationContext})=>{provision(sid,p);return base.commit(sid,p,opts);},
    saveTodos:async(sid:string,p:PreparedOperation,opts?:{auth?:AuthorizationContext})=>{provision(sid,p);return base.saveTodos(sid,p,opts);},
  };
  const ctx:P2TestContext={store,auth:initial,
    expireAuth(){current=null;db.exec('UPDATE sdk_root_leases SET owner_id=NULL,lease_token=NULL,expires_at_ms=NULL');},
    rotateAuth(auth){current=structuredClone(auth);db.prepare('UPDATE sdk_root_leases SET owner_id=?,epoch=?,lease_token=?,expires_at_ms=?').run(auth.ownerId,auth.epoch,auth.leaseToken??'',now+10000);},
    advanceWatermark(){advanceRecyclingWatermark(db,getCommitUpperBound(db));},
    async elapseRetention(){now+=11;},getCommitUpperBound(){return getCommitUpperBound(db);},
  };
  try{await runSessionStoreConformance(store,{phases:['p2'],p2Context:ctx});}finally{db.close();}
});
