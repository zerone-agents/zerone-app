export function toConsoleSyncContent(content: string): string {
  try {
    const blocks: unknown = JSON.parse(content);
    if (!Array.isArray(blocks)) return content;

    const transformed = blocks.map((block) => {
      if (!block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'tool_result') {
        return block;
      }

      const {
        tool_use_id,
        content: output,
        is_error,
        metadata,
        ...rest
      } = block as Record<string, unknown>;
      if (typeof tool_use_id !== 'string') return block;

      return {
        ...rest,
        type: 'tool_result',
        toolUseId: tool_use_id,
        content: output,
        ...(typeof is_error === 'boolean' ? { isError: is_error } : {}),
        ...(metadata === undefined ? {} : { metadata }),
      };
    });

    return JSON.stringify(transformed);
  } catch {
    return content;
  }
}
