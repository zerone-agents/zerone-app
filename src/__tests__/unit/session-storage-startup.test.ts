import assert from 'node:assert/strict';
import test from 'node:test';
import { assertExclusiveDesktopStorageStartup } from '../../../electron/session-storage-startup';

test('automatic upgrade requires packaged default-profile ownership before any server starts',()=>{
  const host={packaged:true,ownsSingleInstanceLock:true,serverRunning:false,customUserDataProfile:false};
  assert.doesNotThrow(()=>assertExclusiveDesktopStorageStartup(host));
  for(const changed of [{packaged:false},{ownsSingleInstanceLock:false},{serverRunning:true},{customUserDataProfile:true}]) {
    assert.throws(()=>assertExclusiveDesktopStorageStartup({...host,...changed}),/exclusive/);
  }
});
