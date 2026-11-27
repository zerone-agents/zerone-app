import { resolve, join } from 'node:path';
import { homedir } from 'node:os';

/** Pass the resolved absolute path to child processes; their cwd may differ. */
export function resolveDataDirectory(env: Record<string,string|undefined>=process.env, home=homedir(), cwd=process.cwd()):string {
  return resolve(cwd,env.ZERONE_DATA_DIR||join(home,'.zerone'));
}
