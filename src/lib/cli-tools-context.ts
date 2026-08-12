import { detectAllCliTools } from './cli-tools-detect';
import { CLI_TOOLS_CATALOG, EXTRA_WELL_KNOWN_BINS } from './cli-tools-catalog';

export function formatCliToolContextLine(
  name: string,
  executable: string,
  version: string | null,
  description?: string,
): string {
  const versionPart = version ? `, v${version}` : '';
  const descriptionPart = description ? `: ${description}` : '';
  return `- ${name} (command: ${executable}${versionPart})${descriptionPart}`;
}

function executableName(binPath: string | null, fallback: string): string {
  return binPath?.split(/[\\/]/).pop() || fallback;
}

export async function buildCliToolsContext(): Promise<string | null> {
  try {
    const { catalog, extra } = await detectAllCliTools();

    const catalogLines = catalog
      .filter(t => t.status === 'installed')
      .map(t => {
        const def = CLI_TOOLS_CATALOG.find(c => c.id === t.id);
        if (!def) return null;
        return formatCliToolContextLine(
          def.name,
          executableName(t.binPath, def.binNames[0]),
          t.version,
          def.summaryEn,
        );
      })
      .filter(Boolean);

    const extraLines = extra.map(t => {
      const def = CLI_TOOLS_CATALOG.find(c => c.id === t.id);
      const entry = EXTRA_WELL_KNOWN_BINS.find(([eid]) => eid === t.id);
      const name = def?.name ?? entry?.[1] ?? t.id;
      return formatCliToolContextLine(
        name,
        executableName(t.binPath, entry?.[2] ?? t.id),
        t.version,
        def?.summaryEn,
      );
    });

    const allLines = [...catalogLines, ...extraLines];
    if (allLines.length === 0) return null;

    return `<available_cli_tools>\nThe following CLI tools are installed on this system and available for use:\n${allLines.join('\n')}\n</available_cli_tools>`;
  } catch {
    return null;
  }
}
