import { NextRequest } from 'next/server';
import { getMessages, getMessagesAround, getSession, addMessage, getDb, StreamGenerationStore } from '@/lib/db';
import type { Message } from '@/types';
import type { MessagesResponse } from '@/types';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';

/** Strip base64 `data` fields from <!--files:...--> HTML comments in message content */
function stripFileData(content: string): string {
  const match = content.match(/^<!--files:(.*?)-->/);
  if (!match) return content;
  try {
    const files = JSON.parse(match[1]);
    const cleaned = files.map((f: Record<string, unknown>) => {
      const { ...rest } = f;
      return rest;
    });
    return `<!--files:${JSON.stringify(cleaned)}-->${content.slice(match[0].length)}`;
  } catch {
    return content;
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = getSession(id);
    if (!session) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }

    const searchParams = request.nextUrl.searchParams;
    if (searchParams.has('generationId') || searchParams.has('commitToken')) {
      const generationId = searchParams.get('generationId');
      const commitToken = searchParams.get('commitToken');
      if (!generationId || !commitToken || ['limit', 'before', 'around'].some(key => searchParams.has(key))) {
        return Response.json({ error: 'Generation reads require a commit token and cannot be paginated' }, { status: 400 });
      }
      const db = getDb();
      // Read the proof and its exact messages from a single SQLite snapshot.
      const result = db.transaction(() => {
        const persisted = new StreamGenerationStore(db).readPersistedGeneration(id, generationId);
        if (!persisted) return { status: 404, body: { error: 'Persisted generation not found' } };
        if (persisted.proof.commitToken !== commitToken) return { status: 409, body: { error: 'Commit token mismatch' } };
        const messages = persisted.messageIds.map(messageId => {
          const message = db.prepare('SELECT *, rowid as _rowid FROM messages WHERE id = ? AND session_id = ?').get(messageId, id) as Message | undefined;
          if (!message) throw new Error('Committed generation message missing');
          if (typeof message.token_usage === 'string') {
            try { message.token_usage = JSON.parse(message.token_usage); } catch { message.token_usage = null; }
          }
          return { ...message, content: stripFileData(message.content) };
        });
        return { status: 200, body: { messages, hasMore: false, proof: persisted.proof } };
      })();
      return Response.json(result.body, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
    }
    const limitParam = searchParams.get('limit');
    const beforeParam = searchParams.get('before');
    const aroundMessageId = searchParams.get('around');

    if (aroundMessageId) {
      const around = getMessagesAround(id, aroundMessageId);
      if (!around) return Response.json({ error: 'Message not found' }, { status: 404 });
      return Response.json({
        ...around,
        messages: around.messages.map((message) => ({
          ...(message as Record<string, unknown>),
          content: stripFileData(String((message as Record<string, unknown>).content ?? '')),
        })),
      });
    }

    const limit = limitParam ? Math.min(Math.max(parseInt(limitParam, 10) || MESSAGE_PAGE_SIZE, 1), 500) : MESSAGE_PAGE_SIZE;
    const beforeRowId = beforeParam ? parseInt(beforeParam, 10) || undefined : undefined;

    const { messages, hasMore } = getMessages(id, { limit, beforeRowId });
    // Sanitize: strip base64 data from file attachments in old messages
    const sanitizedMessages = messages.map(m => ({
      ...m,
      content: stripFileData(m.content),
    }));
    const response: MessagesResponse = { messages: sanitizedMessages, hasMore };
    return Response.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to fetch messages';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = getSession(id);
    if (!session) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }

    const body = await request.json();
    const { content, files } = body;

    if (!content || typeof content !== 'string') {
      return Response.json({ error: 'Content is required' }, { status: 400 });
    }

    // Build message content with file attachments if provided
    let messageContent = content;
    if (files && Array.isArray(files) && files.length > 0) {
      const filesJson = JSON.stringify(files);
      messageContent = `<!--files:${filesJson}-->${content}`;
    }

    // Add user message
    const message = addMessage(id, 'user', messageContent);

    // TODO: Trigger AI response here if needed
    // For now, just return the created message

    return Response.json({ message }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create message';
    return Response.json({ error: message }, { status: 500 });
  }
}
