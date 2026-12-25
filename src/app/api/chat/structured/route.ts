import { NextRequest, NextResponse } from 'next/server';
import { query } from '@zerone-agent/agent-sdk';
import type { AgentOptions, SDKMessage, SDKResultMessage } from '@zerone-agent/agent-sdk';
import { buildToolSubprocessEnv } from '@/lib/tool-subprocess-env';
import { createSdkDiagnostics } from '@/lib/agent-client/diagnostics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function accumulateFromStream(
  stream: AsyncIterable<SDKMessage>,
): Promise<{ text: string; structured: unknown }> {
  let structured: unknown = undefined;
  let text = '';

  for await (const message of stream) {
    if (message.type === 'result' && message.subtype === 'success') {
      const result = message as SDKResultMessage;
      if (result.structured_output !== undefined) {
        structured = result.structured_output;
      }
      if (result.result) {
        text = result.result;
      }
    } else if (message.type === 'assistant') {
      const msg = message.message as
        | { content?: Array<{ type: string; text?: string }> }
        | string;
      if (typeof msg === 'string') {
        text += msg;
      } else if (msg && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === 'text' && block.text) {
            text += block.text;
          }
        }
      }
    }
  }

  return { text, structured };
}

function formatResult(text: string, structured: unknown): unknown {
  if (structured !== undefined) return structured;
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { prompt, outputFormat, options } = body;

    const sessionFields = ['resume', 'sessionId', 'sdkSessionId', 'session_id', 'persistSession'];
    if (sessionFields.some(field => Object.hasOwn(body, field) || (options && Object.hasOwn(options, field)))) {
      return NextResponse.json({ code: 'STATELESS_ENDPOINT', error: 'Session options are not supported by this stateless endpoint' }, { status: 400 });
    }

    if (!prompt) {
      return NextResponse.json({ error: 'prompt is required' }, { status: 400 });
    }

    if (
      !outputFormat ||
      typeof outputFormat !== 'object' ||
      outputFormat.type !== 'json_schema' ||
      !outputFormat.schema ||
      typeof outputFormat.schema !== 'object'
    ) {
      return NextResponse.json(
        { error: 'outputFormat must be { type: "json_schema", schema: { ... } }' },
        { status: 400 },
      );
    }

    const queryOptions: AgentOptions = {
      logger: createSdkDiagnostics(),
      persistSession: false,
      enableFileRevert: false,
      settingSources: [],
      autoDiscoverSkills: false,
      cwd: options?.cwd || process.cwd(),
      model: options?.model,
      outputFormat,
      toolEnv: buildToolSubprocessEnv(),
      toolEnvInherit: false,
    };

    const stream = query({ prompt, options: queryOptions });
    const { text, structured } = await accumulateFromStream(stream);

    return NextResponse.json({ result: formatResult(text, structured) });
  } catch (error) {
    console.error('[structured] Structured query failed:', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
