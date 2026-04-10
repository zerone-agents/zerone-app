import { NextResponse } from 'next/server';
import { findClaudeBinary, getClaudeVersion, findAllClaudeBinaries, classifyClaudePath, isWindows, findGitBash } from '@/lib/platform';
import type { ClaudeInstallInfo } from '@/lib/platform';

export async function GET() {
  try {
    const claudePath = findClaudeBinary();

    // On Windows, check for Git Bash (bash.exe) using the same detection as the SDK runtime.
    // This avoids false negatives when Git is installed but git.exe isn't on PATH.
    const missingGit = isWindows && findGitBash() === null;

    if (!claudePath) {
      const w: string[] = [];
      if (missingGit) w.push('Git Bash not found — some features may not work');
      return NextResponse.json({ connected: false, version: null, binaryPath: null, installType: null, otherInstalls: [], missingGit, warnings: w });
    }
    const version = await getClaudeVersion(claudePath);
    const installType = classifyClaudePath(claudePath);

    // Detect other installations for conflict warning
    let otherInstalls: ClaudeInstallInfo[] = [];
    try {
      const all = findAllClaudeBinaries();
      otherInstalls = all.filter(i => i.path !== claudePath);
    } catch {
      // non-critical — don't fail the status check
    }

    // Build warnings array for non-blocking issues
    const warnings: string[] = [];
    if (missingGit) {
      warnings.push('Git Bash not found — some features may not work');
    }
    if (otherInstalls.length > 0) {
      warnings.push(`${otherInstalls.length} other Claude CLI installation(s) detected`);
    }

    return NextResponse.json({
      // connected = CLI found and returns a version. Git Bash missing is a
      // warning, not a blocker — the CLI itself is still usable for basic ops.
      connected: !!version,
      version,
      binaryPath: claudePath,
      installType,
      otherInstalls,
      missingGit,
      warnings,
    });
  } catch {
    return NextResponse.json({ connected: false, version: null, binaryPath: null, installType: null, otherInstalls: [], missingGit: false, warnings: [] });
  }
}
