import { NextRequest } from 'next/server';
import { resolvePendingPermission } from '@/lib/permission-registry';
import { getPermissionRequest, getSession } from '@/lib/db';
import { SessionApprovedRegistry, getRiskLevel } from '@/lib/permission-policy';
import type { PermissionResponseRequest } from '@/types';
import type { InternalCanUseToolResult } from '@/lib/permission-registry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body: PermissionResponseRequest = await request.json();
    const { permissionRequestId, decision } = body;

    if (!permissionRequestId || !decision) {
      return new Response(
        JSON.stringify({ error: 'permissionRequestId and decision are required' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }

    // Validate against DB before resolving in-memory
    const dbRecord = getPermissionRequest(permissionRequestId);
    if (!dbRecord) {
      console.log('[permission API] request not found:', permissionRequestId);
      return new Response(
        JSON.stringify({ error: 'Permission request not found', code: 'NOT_FOUND' }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      );
    }
    console.log('[permission API] request status:', permissionRequestId, dbRecord.status);
    if (dbRecord.status !== 'pending') {
      console.log('[permission API] request already resolved:', permissionRequestId, dbRecord.status, dbRecord.message);
      return new Response(
        JSON.stringify({ error: `Permission request already resolved (status: ${dbRecord.status})`, code: 'ALREADY_RESOLVED' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }

    let result: InternalCanUseToolResult;
    if (decision.behavior === 'deny') {
      result = {
        behavior: 'deny',
        message: decision.message,
      };
    } else {
      result = {
        behavior: decision.behavior,
        ...(decision.updatedInput ? { updatedInput: decision.updatedInput } : {}),
      };

      if (decision.behavior === 'allow_session') {
        const session = getSession(dbRecord.session_id);
        if (session) {
          let toolInput: unknown;
          try { toolInput = JSON.parse(dbRecord.tool_input); } catch { toolInput = undefined; }
          const riskLevel = getRiskLevel(dbRecord.tool_name, toolInput);
          SessionApprovedRegistry.approve(dbRecord.session_id, riskLevel);
          console.log('[permission API] Session-level approval cached:', dbRecord.session_id, riskLevel);
        }
      }
    }

    const found = resolvePendingPermission(permissionRequestId, result);

    if (!found) {
      return new Response(
        JSON.stringify({
          error: 'Permission request exists in DB but the in-memory waiter is gone (process may have restarted)',
          code: 'WAITER_GONE',
        }),
        { status: 410, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(
      JSON.stringify({ success: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error';
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
