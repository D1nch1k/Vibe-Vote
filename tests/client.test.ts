import { afterEach, describe, expect, it, vi } from 'vitest';
import { TrackSync, type PendingState } from '../src/client/trackSync';
import type { TrackItem } from '../src/shared/types';

const track: TrackItem = {
  id: 't1',
  title: 'Instant Crush',
  artist: 'Daft Punk',
  genre: 'Electronic',
  votes: 0,
  votedByMe: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const secondTrack: TrackItem = { ...track, id: 't2', title: 'Second Track' };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function createSync() {
  const queues: TrackItem[][] = [];
  const pending: PendingState[] = [];
  const actionErrors: Array<string | null> = [];
  const loadErrors: Array<string | null> = [];
  const sync = new TrackSync({
    onQueue: (tracks) => queues.push(tracks),
    onLoadError: (message) => loadErrors.push(message),
    onActionError: (message) => actionErrors.push(message),
    onLoading: () => undefined,
    onPending: (state) => pending.push(state),
  });

  return {
    sync,
    queues,
    pending,
    actionErrors,
    lastQueue: () => queues[queues.length - 1] ?? [],
    lastPending: () => pending[pending.length - 1],
  };
}

describe('TrackSync client coordination', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ignores a stale GET response that resolves after a newer write result', async () => {
    const staleGet = deferred<Response>();
    const freshGet = deferred<Response>();
    let getCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url === '/api/tracks' && (init?.method ?? 'GET') === 'GET') {
        getCalls += 1;
        if (getCalls === 1) return Promise.resolve(jsonResponse([track]));
        if (getCalls === 2) return staleGet.promise;
        return freshGet.promise;
      }
      return Promise.resolve(jsonResponse({ track: { ...track, votes: 1, votedByMe: true } }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { sync, lastQueue } = createSync();
    await sync.loadTracks();
    expect(lastQueue()[0]?.votes).toBe(0);

    const poll = sync.loadTracks();
    expect(await sync.toggleVote(track)).toBe(true);
    expect(lastQueue()[0]).toMatchObject({ votes: 1, votedByMe: true });

    staleGet.resolve(jsonResponse([track]));
    await poll;
    await settle();
    expect(lastQueue()[0]).toMatchObject({ votes: 1, votedByMe: true });

    freshGet.resolve(jsonResponse([{ ...track, votes: 2, votedByMe: true }]));
    await settle();
    expect(lastQueue()[0]?.votes).toBe(2);
  });

  it('runs a queued refresh after an in-flight read finishes instead of dropping it', async () => {
    const firstRead = deferred<Response>();
    let getCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (String(input) === '/api/tracks' && (init?.method ?? 'GET') === 'GET') {
        getCalls += 1;
        if (getCalls === 1) return Promise.resolve(jsonResponse([track]));
        if (getCalls === 2) return firstRead.promise;
        return Promise.resolve(jsonResponse([{ ...track, votes: 7, votedByMe: true }]));
      }
      return Promise.resolve(jsonResponse([track]));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { sync, lastQueue } = createSync();
    await sync.loadTracks();

    const first = sync.loadTracks();
    const second = sync.loadTracks();
    expect(getCalls).toBe(2);

    firstRead.resolve(jsonResponse([{ ...track, votes: 1 }]));
    await first;
    await second;
    await settle();

    expect(getCalls).toBe(3);
    expect(lastQueue()[0]).toMatchObject({ votes: 7, votedByMe: true });
  });

  it('clears a stalled vote on deadline, unblocks polling and refreshes the queue', async () => {
    vi.useFakeTimers();
    const afterTimeout = deferred<Response>();
    let getCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.includes('/vote')) return new Promise<Response>(() => undefined);
      getCalls += 1;
      if (getCalls === 1) return Promise.resolve(jsonResponse([track]));
      if (getCalls === 2) return Promise.resolve(jsonResponse([{ ...track, votes: 3, votedByMe: true }]));
      return afterTimeout.promise;
    });
    vi.stubGlobal('fetch', fetchMock);

    const { sync, lastQueue, lastPending, actionErrors } = createSync();
    await sync.loadTracks();

    const vote = sync.toggleVote(track);
    await vi.advanceTimersByTimeAsync(0);
    expect(lastPending()?.voting.has(track.id)).toBe(true);

    await sync.loadTracks();
    expect(lastQueue()[0]?.votes).toBe(3);
    expect(lastPending()?.voting.has(track.id)).toBe(true);

    await vi.advanceTimersByTimeAsync(5000);
    expect(await vote).toBe(false);
    expect(lastPending()?.voting.has(track.id)).toBe(false);
    expect(actionErrors.at(-1)).toContain('Время ожидания');
    expect(fetchMock).toHaveBeenCalledTimes(4);

    afterTimeout.resolve(jsonResponse([{ ...track, votes: 5, votedByMe: true }]));
    await vi.advanceTimersByTimeAsync(0);
    expect(lastQueue()[0]?.votes).toBe(5);
  });

  it('refreshes after a 409 conflict even while another write is still pending and recovers with server state', async () => {
    const secondVote = deferred<Response>();
    let getCalls = 0;
    let secondVoted = false;
    let withdrawn = false;
    const serverTrack = () => withdrawn
      ? { ...track, votes: 0, votedByMe: false }
      : { ...track, votes: 1, votedByMe: true };
    const serverSecond = () => secondVoted
      ? { ...secondTrack, votes: 1, votedByMe: true }
      : secondTrack;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/tracks' && method === 'GET') {
        getCalls += 1;
        if (getCalls === 1) return Promise.resolve(jsonResponse([track, secondTrack]));
        return Promise.resolve(jsonResponse([serverTrack(), serverSecond()]));
      }
      if (url === `/api/tracks/${track.id}/vote` && method === 'POST') {
        return Promise.resolve(jsonResponse({ error: 'Вы уже голосовали за этот трек' }, 409));
      }
      if (url === `/api/tracks/${secondTrack.id}/vote` && method === 'POST') {
        return secondVote.promise;
      }
      if (url === `/api/tracks/${track.id}/vote` && method === 'DELETE') {
        withdrawn = true;
        return Promise.resolve(jsonResponse({ track: serverTrack() }));
      }
      return Promise.resolve(jsonResponse([track]));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { sync, lastQueue, lastPending, actionErrors } = createSync();
    await sync.loadTracks();
    const beforeConflict = lastQueue()[0] as TrackItem;
    expect(beforeConflict.votedByMe).toBe(false);

    const conflict = sync.toggleVote(beforeConflict);
    const continuing = sync.toggleVote(secondTrack);
    expect(await conflict).toBe(false);
    await settle();

    expect(actionErrors.at(-1)).toBe('Вы уже голосовали за этот трек');
    expect(getCalls).toBeGreaterThanOrEqual(2);
    expect(lastPending()?.voting.has(secondTrack.id)).toBe(true);
    expect(lastQueue()[0]).toMatchObject({ votes: 1, votedByMe: true });

    secondVoted = true;
    secondVote.resolve(jsonResponse({ track: serverSecond() }));
    expect(await continuing).toBe(true);
    await settle();
    expect(lastQueue().find((item) => item.id === secondTrack.id)).toMatchObject({ votes: 1, votedByMe: true });
    expect(lastPending()?.voting.size).toBe(0);

    const recovered = lastQueue().find((item) => item.id === track.id) as TrackItem;
    expect(await sync.toggleVote(recovered)).toBe(true);
    await settle();
    expect(lastQueue().find((item) => item.id === track.id)).toMatchObject({ votes: 0, votedByMe: false });
  });
});
