import { NextRequest, NextResponse } from 'next/server';
import { getConversation } from '@/lib/conversation-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const { sessionId, serverName } = await request.json();

    if (!sessionId || !serverName) {
      return NextResponse.json({ error: 'sessionId and serverName are required' }, { status: 400 });
    }

    const conversation = getConversation(sessionId);
    if (!conversation) {
      return NextResponse.json({ success: false, error: 'No active conversation' }, { status: 404 });
    }

    // reconnectMcpServer() is not available in open-agent-sdk's Agent class.
    // MCP connections are managed during agent setup and cannot be hot-reconnected.
    void conversation;
    return NextResponse.json({ success: false, error: 'MCP hot-reconnect is not supported with the current SDK' }, { status: 501 });
  } catch (error) {
    console.error('[mcp/reconnect] Failed to reconnect MCP server:', error);
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}
