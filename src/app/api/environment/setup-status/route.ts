import { execFile } from 'child_process';
import { promisify } from 'util';
import { getExpandedPath, isMac, isWindows } from '@/lib/platform';

const execFileAsync = promisify(execFile);

async function isAvailable(binaries: string[]): Promise<boolean> {
  const command = isWindows ? 'where' : '/usr/bin/which';
  const env = { ...process.env, PATH: getExpandedPath() };

  for (const binary of binaries) {
    try {
      await execFileAsync(command, [binary], {
        timeout: 3000,
        env,
        shell: isWindows,
      });
      return true;
    } catch {
      // Try the next supported command name.
    }
  }

  return false;
}

export async function GET() {
  if (!isMac && !isWindows) {
    return Response.json({
      platform: null,
      tools: { homebrew: true, git: true, node: true, python: true, officecli: true },
    });
  }

  const platform = isWindows ? 'windows' : 'macos';
  const [homebrew, git, node, python, officecli] = await Promise.all([
    isMac ? isAvailable(['brew']) : Promise.resolve(true),
    isAvailable(['git']),
    isAvailable(['node']),
    isAvailable(isWindows ? ['python', 'py'] : ['python3', 'python']),
    isAvailable(['officecli']),
  ]);

  return Response.json({
    platform,
    tools: { homebrew, git, node, python, officecli },
  });
}
