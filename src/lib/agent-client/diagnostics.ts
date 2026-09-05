import type { DiagnosticsSink } from '@zerone-agent/agent-sdk';
import { createDiagnosticLogger, type DiagnosticLogger } from '../diagnostic-log';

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
