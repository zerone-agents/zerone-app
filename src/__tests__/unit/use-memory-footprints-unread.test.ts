import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readMemoryFootprintsUnread } from '../../hooks/useMemoryFootprintsUnread';

describe('readMemoryFootprintsUnread', () => {
  it('returns undefined when the request fails before receiving a response', async () => {
    const result = await readMemoryFootprintsUnread(async () => {
      throw new TypeError('Failed to fetch');
    });

    assert.equal(result, undefined);
  });

  it('returns undefined when the response body is invalid JSON', async () => {
    const result = await readMemoryFootprintsUnread(async () => ({
      ok: true,
      async json() { throw new SyntaxError('Invalid JSON'); },
    }));

    assert.equal(result, undefined);
  });

  it('returns undefined for unsuccessful HTTP responses', async () => {
    const result = await readMemoryFootprintsUnread(async () => ({
      ok: false,
      async json() { return {}; },
    }));

    assert.equal(result, undefined);
  });

  it('returns the unread state from a successful response', async () => {
    const unread = await readMemoryFootprintsUnread(async () => ({
      ok: true,
      async json() { return { unread: true }; },
    }));
    const read = await readMemoryFootprintsUnread(async () => ({
      ok: true,
      async json() { return { unread: false }; },
    }));

    assert.equal(unread, true);
    assert.equal(read, false);
  });

  it('recovers on the next reload after a transient request failure', async () => {
    let attempts = 0;
    const fetcher = async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Failed to fetch');
      return {
        ok: true,
        async json() { return { unread: true }; },
      };
    };

    assert.equal(await readMemoryFootprintsUnread(fetcher), undefined);
    assert.equal(await readMemoryFootprintsUnread(fetcher), true);
  });
});
