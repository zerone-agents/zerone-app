import { NextRequest, NextResponse } from 'next/server';
import { addErrorMessage, addMessage, updateMessageContent, updateMessageBySessionAndHint, updateLatestAssistantMessage, updateMessageFeedback, getSession } from '@/lib/db';

export const runtime = 'nodejs';

/**
 * POST /api/chat/messages
 * Persist a message to the DB without triggering the model.
 * Used by image-gen mode to write user/assistant messages directly.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { session_id, role, content, generation_id } = body as {
      session_id: string;
      role: 'user' | 'assistant' | 'error';
      content: string;
      generation_id?: string | number;
    };

    if (!session_id || !role || !content) {
      return NextResponse.json(
        { error: 'session_id, role, and content are required' },
        { status: 400 },
      );
    }

    const session = getSession(session_id);
    if (!session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const message = role === 'error' && generation_id !== undefined
      ? addErrorMessage(session_id, content, generation_id)
      : addMessage(session_id, role, content);
    return NextResponse.json({ message });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to save message';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

/**
 * PUT /api/chat/messages
 * Update the content of an existing message.
 * Used to replace image-gen-request with image-gen-result after generation.
 *
 * Tries message_id first. If no rows updated (temp ID), falls back to
 * searching by session_id + prompt_hint for the real DB message.
 */
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const { message_id, content, session_id, prompt_hint, raw_request_block } = body as {
      message_id: string;
      content: string;
      session_id?: string;
      prompt_hint?: string;
      raw_request_block?: string;
    };

    if (!content) {
      return NextResponse.json(
        { error: 'content is required' },
        { status: 400 },
      );
    }

    // Try direct update by message_id
    let changes = 0;
    let updatedMessageId = message_id;
    let fallbackUsed = false;

    if (message_id) {
      changes = updateMessageContent(message_id, content);
    }

    // Fallback: search by session + exact block or prompt hint
    if (changes === 0 && session_id && (raw_request_block || prompt_hint)) {
      const result = updateMessageBySessionAndHint(session_id, content, raw_request_block, prompt_hint);
      changes = result.changes;
      if (result.messageId) {
        updatedMessageId = result.messageId;
        fallbackUsed = true;
      }
    }

    if (changes === 0) {
      return NextResponse.json(
        { error: 'Message not found' },
        { status: 404 },
      );
    }

    return NextResponse.json({ ok: true, updated_message_id: updatedMessageId, fallback_used: fallbackUsed });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to update message';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

/**
 * PATCH /api/chat/messages
 * Update the latest assistant message content in a session.
 * Used to sync accurate reasoning duration from frontend after stream completes.
 */
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const { session_id, content, message_id, feedback } = body as {
      session_id?: string;
      content?: string;
      message_id?: string;
      feedback?: 'positive' | 'negative' | null;
    };

    if (message_id !== undefined && feedback !== undefined) {
      if (!['positive', 'negative', null].includes(feedback)) {
        return NextResponse.json({ error: 'Invalid feedback value' }, { status: 400 });
      }
      const changes = updateMessageFeedback(message_id, feedback);
      if (changes === 0) {
        return NextResponse.json({ error: 'Message not found' }, { status: 404 });
      }
      return NextResponse.json({ ok: true });
    }

    if (!session_id || !content) {
      return NextResponse.json({ error: 'session_id and content are required' }, { status: 400 });
    }

    const changes = updateLatestAssistantMessage(session_id, content);
    if (changes === 0) {
      return NextResponse.json({ error: 'No assistant message found' }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Failed to update message';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
