import { join } from 'node:path';
import { homedir } from 'node:os';
import { getDb, getSession } from '@/lib/db';
import { rebuildImportSnapshot } from '@/lib/session-store/rebuild-import-snapshot';

/** Explicit repair from the standard legacy directory; never accepts an arbitrary path. */
export async function POST(_request: Request, { params }: { params: Promise<{id:string}> }) {
  const {id}=await params;
  if(!getSession(id))return Response.json({code:'SESSION_NOT_FOUND'},{status:404});
  try {
    await rebuildImportSnapshot(getDb(),id,join(process.env.HOME??process.env.USERPROFILE??homedir(),'.agents','sessions'));
    return Response.json({ok:true},{headers:{'Cache-Control':'no-store'}});
  } catch {return Response.json({code:'IMPORT_SNAPSHOT_REBUILD_REFUSED'},{status:409,headers:{'Cache-Control':'no-store'}});}
}
