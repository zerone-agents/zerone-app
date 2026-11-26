import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from '../../app/api/files/secure-preview-save/route';

test('rejects unauthenticated save streams before consuming the body', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let supplied = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      supplied++;
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  });
  const request = new NextRequest('http://localhost:3190/api/files/secure-preview-save', {
    method: 'POST', body, duplex: 'half',
  } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' });
  const response = await POST(request);
  assert.equal(response.status, 403);
  assert.equal(cancelled, true);
  assert.ok(supplied <= 1);
});
