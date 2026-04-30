import { NextRequest } from 'next/server';
import { resolvePendingQuestion, rejectPendingQuestion } from '@/lib/question-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface QuestionAnswerRequest {
  questionId: string;
  answer?: string;
  dismiss?: boolean;
}

export async function POST(request: NextRequest) {
  try {
    const body: QuestionAnswerRequest = await request.json();
    const { questionId, answer, dismiss } = body;

    if (!questionId) {
      return new Response(
        JSON.stringify({ error: 'questionId is required' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (dismiss) {
      const rejected = rejectPendingQuestion(questionId);
      if (!rejected) {
        return new Response(
          JSON.stringify({ error: 'Question not found', code: 'NOT_FOUND' }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ success: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (answer === undefined) {
      return new Response(
        JSON.stringify({ error: 'questionId and answer are required' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }

    const resolved = resolvePendingQuestion(questionId, answer);

    if (!resolved) {
      return new Response(
        JSON.stringify({ 
          error: 'Question not found or already answered',
          code: 'NOT_FOUND'
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(
      JSON.stringify({ success: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error';
    console.error('[question API] Error:', message);
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
