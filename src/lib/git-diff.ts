export function buildUntrackedDiff(relPath: string, content: string): string {
  const hasTrailingNewline = content.endsWith('\n');
  const lines = hasTrailingNewline ? content.slice(0, -1).split('\n') : content.split('\n');
  const count = lines.length;
  let diff = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${count} @@\n`;
  for (const line of lines) {
    diff += `+${line}\n`;
  }
  if (!hasTrailingNewline) {
    diff += '\\ No newline at end of file\n';
  }
  return diff;
}
