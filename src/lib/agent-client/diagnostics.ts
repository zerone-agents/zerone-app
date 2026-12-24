import type { DiagnosticsSink } from '@zerone-agent/agent-sdk';
import { createDiagnosticLogger, type DiagnosticLogger } from '../diagnostic-log';
import { getLocalDateString } from '../utils';

// Read only the SDK's environment field, never a date mentioned in memory or instructions.
function readPromptDate(prompt: string | undefined): string | null {
  if (typeof prompt !== 'string') return null;
  const tags = [...prompt.matchAll(/^<\/?environment>$/gm)];
  if (tags.length !== 2 || tags[0][0] !== '<environment>' || tags[1][0] !== '</environment>') return null;
  const fields = prompt.slice(tags[0].index, tags[1].index).match(/^Today's date:.*$/gm);
  if (fields?.length !== 1) return null;
  // SDK 4.2.9 reports a local calendar date with a zone and UTC offset.
  // Validate the day without converting it to the host's timezone.
  const iso = fields[0].match(/^Today's date: (\d{4}-\d{2}-\d{2}) \((?:local time|[A-Za-z0-9_+./:-]+), UTC[+-](?:[01]\d|2[0-3]):[0-5]\d\)$/)?.[1];
  if (iso) {
    const day = new Date(iso);
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === iso ? iso : null;
  }
  const value = fields[0].match(/^Today's date: ([A-Za-z]{3} [A-Za-z]{3} \d{2} \d{4})$/)?.[1];
  if (!value) return null;
  const date = new Date(value);
  return date.toDateString() === value ? getLocalDateString(date) : null;
}

/** One observation per chat query, not per provider/tool round trip. */
export function logPromptDate(sessionId: string, generationId: string | undefined, prompt: string | undefined): void {
  try {
    const localDate = getLocalDateString();
    const promptDate = readPromptDate(prompt);
    createDiagnosticLogger({ source: 'server' }).info('session.prompt-date', {
      sessionId,
      generationId,
      sdkVersion: process.env.AGENT_SDK_VERSION || 'unknown',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time',
      localDate,
      promptDate,
      status: !promptDate ? 'unknown' : promptDate === localDate ? 'match' : 'mismatch',
    });
  } catch {
    // A diagnostic failure must not interrupt the chat or expose the prompt.
  }
}

export function createSdkDiagnostics(
  logger: DiagnosticLogger = createDiagnosticLogger({ source: 'server' }),
  context: Record<string, unknown> = {},
): DiagnosticsSink {
  return {
    // SDK debug/trace can contain tool inputs; retain the App's quiet default.
    debug: () => {},
    trace: () => {},
    warn: (message, fields) => logger.warn(message, { ...context, ...fields }),
    error: (message, fields) => logger.error(message, undefined, { ...context, ...fields }),
    child: (fields) => createSdkDiagnostics(logger, { ...context, ...fields }),
  };
}
