import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTrack, fetchTracks, voteTrack } from '../src/api/tracksApi';
import { createApp } from '../src/server/app';
import { GENRE_FALLBACK, GENRE_MAX_LENGTH, type TrackItem } from '../src/shared/types';

const song = { title: 'Instant Crush', artist: 'Daft Punk', genre: 'Electronic' };
const stored = { ...song, id: 'existing', votes: 4, createdAt: '2026-01-01T00:00:00.000Z' };
const voteUrl = '/api/tracks/existing/vote';

describe('Track request deadlines', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    { method: 'GET', run: fetchTracks },
    { method: 'POST', run: (signal: AbortSignal) => createTrack(song, signal) },
    { method: 'POST vote', run: (signal: AbortSignal) => voteTrack(stored.id, 'POST', signal) },
    { method: 'DELETE', run: (signal: AbortSignal) => voteTrack(stored.id, 'DELETE', signal) },
  ])('releases a stalled $method even if the transport ignores cancellation', async ({ run }) => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const result = expect(run(controller.signal)).rejects.toThrow('Время ожидания');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    await result;
  });
});

describe('VibeVote API', () => {
  let tempDir = '';
  let storePath = '';

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibevote-test-'));
    storePath = path.join(tempDir, 'store.json');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('persists a created track across new createApp instances', async () => {
    const app1 = createApp(storePath);
    const createdRes = await request(app1)
      .post('/api/tracks')
      .send({ title: 'Instant Crush', artist: 'Daft Punk', genre: 'Electronic' })
      .expect(201);

    const created = createdRes.body as TrackItem;
    expect(created.title).toBe('Instant Crush');
    expect(created.artist).toBe('Daft Punk');
    expect(created.genre).toBe('Electronic');
    expect(created.votes).toBe(0);
    expect(created).toEqual({ ...song, id: created.id, createdAt: created.createdAt, votes: 0, votedByMe: false });

    const app2 = createApp(storePath);
    const listRes = await request(app2).get('/api/tracks').expect(200);
    const tracks = listRes.body as TrackItem[];

    expect(tracks.some((track) => track.id === created.id && track.title === 'Instant Crush')).toBe(true);
  });

  it('always places the track with the highest votes first', async () => {
    await fs.writeFile(storePath, '[]\n', 'utf8');
    const app = createApp(storePath);

    const firstRes = await request(app)
      .post('/api/tracks')
      .send({ title: 'First Track', artist: 'Artist A', genre: 'Rock' })
      .expect(201);
    const secondRes = await request(app)
      .post('/api/tracks')
      .send({ title: 'Second Track', artist: 'Artist B', genre: 'Hip-Hop' })
      .expect(201);

    const first = firstRes.body as TrackItem;
    const second = secondRes.body as TrackItem;

    await request(app).post(`/api/tracks/${second.id}/vote`).send({ userId: 'u-1' }).expect(200);
    await request(app).post(`/api/tracks/${second.id}/vote`).send({ userId: 'u-2' }).expect(200);
    await request(app).post(`/api/tracks/${first.id}/vote`).send({ userId: 'u-3' }).expect(200);

    const listRes = await request(app).get('/api/tracks').expect(200);
    const tracks = listRes.body as TrackItem[];

    expect(tracks[0]?.id).toBe(second.id);
    expect(tracks[0]?.votes).toBe(2);
    expect(tracks[1]?.id).toBe(first.id);
    expect(tracks[1]?.votes).toBe(1);
  });

  it('returns 400 when title is empty', async () => {
    const app = createApp(storePath);
    const res = await request(app)
      .post('/api/tracks')
      .send({ title: '   ', artist: 'M83', genre: 'Electronic' })
      .expect(400);

    expect(res.body.error).toBeTypeOf('string');
  });

  it('returns 400 when genre is missing', async () => {
    const app = createApp(storePath);
    const res = await request(app)
      .post('/api/tracks')
      .send({ title: 'Midnight City', artist: 'M83' })
      .expect(400);

    expect(res.body.error).toBeTypeOf('string');
  });

  it('returns 400 when genre is empty or whitespace', async () => {
    const app = createApp(storePath);
    const res = await request(app)
      .post('/api/tracks')
      .send({ title: 'Midnight City', artist: 'M83', genre: '   ' })
      .expect(400);

    expect(res.body.error).toBeTypeOf('string');
  });

  it('returns 400 when genre is longer than the limit', async () => {
    const app = createApp(storePath);
    const res = await request(app)
      .post('/api/tracks')
      .send({ title: 'Midnight City', artist: 'M83', genre: 'x'.repeat(GENRE_MAX_LENGTH + 1) })
      .expect(400);

    expect(res.body.error).toBeTypeOf('string');
  });

  it('trims and stores a valid genre', async () => {
    const app = createApp(storePath);
    const res = await request(app)
      .post('/api/tracks')
      .send({ ...song, genre: '  Electronic  ' })
      .expect(201);

    const created = res.body as TrackItem;
    expect(created.genre).toBe('Electronic');
  });

  it('reads legacy tracks without genre with a fallback and keeps the file untouched on GET', async () => {
    const legacy = [
      {
        id: 'legacy-1',
        title: 'Instant Crush',
        artist: 'Daft Punk',
        votes: 4,
        createdAt: '2026-01-10T10:00:00.000Z',
      },
    ];
    const rawLegacy = `${JSON.stringify(legacy, null, 2)}\n`;
    await fs.writeFile(storePath, rawLegacy, 'utf8');

    const app = createApp(storePath);
    const listRes = await request(app).get('/api/tracks').expect(200);
    const tracks = listRes.body as TrackItem[];

    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.id).toBe('legacy-1');
    expect(tracks[0]?.genre).toBe(GENRE_FALLBACK);
    expect(tracks[0]?.votes).toBe(4);

    const stillRaw = await fs.readFile(storePath, 'utf8');
    expect(stillRaw).toBe(rawLegacy);
  });

  it('votes for a legacy track without genre and persists the fallback genre', async () => {
    const legacy = [
      {
        id: 'legacy-1',
        title: 'Instant Crush',
        artist: 'Daft Punk',
        votes: 4,
        createdAt: '2026-01-10T10:00:00.000Z',
      },
    ];
    await fs.writeFile(storePath, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8');

    const app = createApp(storePath);
    const voteRes = await request(app)
      .post('/api/tracks/legacy-1/vote')
      .send({ userId: 'u-1' })
      .expect(200);

    const voted = voteRes.body.track as TrackItem;
    expect(voted.votes).toBe(5);
    expect(voted.genre).toBe(GENRE_FALLBACK);

    const stored = JSON.parse(await fs.readFile(storePath, 'utf8')) as TrackItem[];
    expect(stored[0]?.genre).toBe(GENRE_FALLBACK);
  });

  it('returns 404 when voting for a non-existent track id', async () => {
    const app = createApp(storePath);
    const res = await request(app)
      .post('/api/tracks/non-existent-id/vote')
      .send({ userId: 'u-1' })
      .expect(404);

    expect(res.body.error).toBeTypeOf('string');
    await request(app).delete('/api/tracks/non-existent-id/vote').expect(404);
  });

  it('keeps votes private per cookie across reloads and only withdraws the guest’s own vote', async () => {
    await fs.writeFile(storePath, JSON.stringify([stored]));
    const app = createApp(storePath);
    const guest = request.agent(app);
    const other = request.agent(app);
    const initial = await guest.get('/api/tracks').expect(200).expect('Cache-Control', /no-store/);
    const cookie = String(initial.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=(Lax|Strict)/i);
    const [pair = ''] = cookie.split(';');
    const [, token = ''] = pair.split('=');
    expect(token).not.toBe('');
    expect(initial.body).toEqual([{ ...stored, votedByMe: false }]);

    const voted = await guest.post(voteUrl).send({ userId: 'client' }).expect(200);
    const mine = { ...stored, votes: 5, votedByMe: true };
    expect(voted.body).toEqual({ track: mine });
    const afterVote = await fs.readFile(storePath, 'utf8');
    expect(afterVote).not.toContain(token.split('.')[0]);
    await guest.post(voteUrl).set('x-user-id', 'another').send({ userId: 'another' }).expect(409);
    await other.delete(voteUrl).expect(409);
    expect(await fs.readFile(storePath, 'utf8')).toBe(afterVote);
    await request(createApp(storePath)).get('/api/tracks').set('Cookie', pair).expect(200, [mine]);
    const tampered = pair.slice(0, -1) + (pair.endsWith('0') ? '1' : '0');
    await request(app).get('/api/tracks').set('Cookie', tampered).expect('Set-Cookie', /HttpOnly/)
      .expect(200, [{ ...mine, votedByMe: false }]);
    await other.get('/api/tracks').expect(200, [{ ...mine, votedByMe: false }]);
    await other.post(voteUrl).send({ userId: 'client' }).expect(200);
    await guest.delete(voteUrl).expect(200, { track: { ...mine, votedByMe: false } });
    await other.get('/api/tracks').expect(200, [mine]);
    await other.delete(voteUrl).expect(200, { track: { ...stored, votedByMe: false } });
    await guest.post(voteUrl).expect(200, { track: mine });
  });

  it('initializes a missing store once and accepts parallel votes on different tracks from one guest', async () => {
    const guest = request.agent(createApp(storePath));
    const response = await guest.get('/api/tracks').expect(200);
    const initial = response.body as TrackItem[];
    expect(initial.length).toBeGreaterThan(1);
    expect(await fs.readdir(tempDir)).toEqual(['store.json']);
    await Promise.all(initial.map(({ id }) => guest.post(`/api/tracks/${id}/vote`).expect(200)));
    await guest.get('/api/tracks').expect(200, initial.map((track) => ({
      ...track, votedByMe: true, votes: track.votes + 1,
    })));
  });

  it('serializes competing votes and withdrawals without losing concurrent guest votes', async () => {
    await fs.writeFile(storePath, JSON.stringify([stored]));
    const app = createApp(storePath);
    const guest = request.agent(app);
    await guest.get('/api/tracks').expect(200);
    const votes = await Promise.all(Array.from({ length: 5 }, () => guest.post(voteUrl)));
    expect(votes.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409]);
    const [first, second] = await Promise.all([
      guest.delete(voteUrl), guest.delete(voteUrl),
      ...Array.from({ length: 6 }, () => request(app).post(voteUrl).expect(200)),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    await guest.get('/api/tracks').expect(200, [{ ...stored, votes: 10, votedByMe: false }]);
  });

  it('accepts just one normalized title/artist pair across concurrent creates, regardless of genre', async () => {
    await fs.writeFile(storePath, '[]');
    const app = createApp(storePath);
    const results = await Promise.all([song,
      { title: '  INSTANT\t crush  ', artist: 'DAFT   punk', genre: 'Pop' },
      { title: 'instant  CRUSH', artist: ' daft punk ', genre: 'Rock' },
    ].map((dto) => request(app).post('/api/tracks').send(dto)));
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409, 409]);
    await request(app).post('/api/tracks').send({ ...song, artist: 'Cover' }).expect(201);
    await request(app).post('/api/tracks').send({ ...song, title: 'Something else' }).expect(201);
    const list = await request(app).get('/api/tracks').expect(200);
    expect(list.body).toHaveLength(3);
  });

  it('orders ties by creation time and accepts a valid empty array without seeding', async () => {
    const app = createApp(storePath);
    await fs.writeFile(storePath, '[]');
    await request(app).get('/api/tracks').expect(200, []);
    const earlier = { ...stored, id: 'early', title: 'Early', createdAt: '2025-01-01T00:00:00.000Z' };
    await fs.writeFile(storePath, JSON.stringify([stored, earlier]));
    await request(app).get('/api/tracks').expect(200, [
      { ...earlier, votedByMe: false }, { ...stored, votedByMe: false },
    ]);
  });

  it.each([
    '', ' \r\n', '{"private":"do-not-log"', '{}', JSON.stringify([stored, null]),
    JSON.stringify([stored, { id: 'bad' }]), JSON.stringify([stored, stored]),
    ...[{ votes: -1 }, { votes: 1.5 }, { createdAt: 'bad' }, { artist: '  ' }, { genre: 42 },
      { voterIds: 'wrong' }, { voterIds: [null] }, { votes: 0, voterIds: ['a'.repeat(64)] },
      { voterIds: ['a'.repeat(64), 'a'.repeat(64)] },
    ].map((fields) => JSON.stringify([{ ...stored, ...fields }])),
  ])('refuses to rewrite damaged store #%# and logs no private data', async (raw) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await fs.writeFile(storePath, raw);
    const app = createApp(storePath);
    const failure = { error: 'Внутренняя ошибка сервера' };
    await request(app).get('/api/tracks?private=do-not-log').set('Cookie', 'secret=do-not-log').expect(500, failure);
    await request(app).post('/api/tracks').send({ ...song, title: 'do-not-log' }).expect(500, failure);
    await request(app).post(voteUrl).expect(500, failure);
    expect(await fs.readFile(storePath, 'utf8')).toBe(raw);
    expect(await fs.readdir(tempDir)).toEqual(['store.json']);
    expect(log).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(log.mock.calls)).not.toContain('do-not-log');
    expect(JSON.stringify(log.mock.calls)).not.toContain('store.json');
  });

  it('does not silently replace invalid UTF-8 bytes within an otherwise valid track', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bytes = Buffer.from(JSON.stringify([stored]));
    bytes[bytes.indexOf(stored.title)] = 0xff;
    await fs.writeFile(storePath, bytes);
    await request(createApp(storePath)).post(voteUrl).expect(500);
    expect(await fs.readFile(storePath)).toEqual(bytes);
  });

  it('backs up the exact previous bytes only before changes', async () => {
    const raw = ` [${JSON.stringify(stored)}]\r\n`;
    await fs.writeFile(storePath, raw);
    const guest = request.agent(createApp(storePath));
    await guest.get('/api/tracks').expect(200);
    await guest.post('/api/tracks').send(song).expect(409);
    expect(await fs.readdir(tempDir)).toEqual(['store.json']);
    await guest.post(voteUrl).expect(200);
    const voted = await fs.readFile(storePath, 'utf8');
    await guest.post(voteUrl).expect(409);
    expect(await fs.readFile(`${storePath}.bak`, 'utf8')).toBe(raw);
    await guest.delete(voteUrl).expect(200);
    expect(await fs.readFile(`${storePath}.bak`, 'utf8')).toBe(voted);
  });

  it('leaves the original intact if a backup cannot be saved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const raw = JSON.stringify([stored]);
    await fs.writeFile(storePath, raw);
    await fs.mkdir(`${storePath}.bak`);
    await request(createApp(storePath)).post(voteUrl).expect(500);
    expect(await fs.readFile(storePath, 'utf8')).toBe(raw);
  });

  it.each([{ artist: '  ' }, { title: 'x'.repeat(81) }, { artist: 'x'.repeat(61) }, { title: 2 }])(
    'rejects invalid input %j before writing', async (fields) => {
      await request(createApp(storePath)).post('/api/tracks').send({ ...song, ...fields }).expect(400);
      expect(await fs.readdir(tempDir)).toEqual([]);
    }
  );

  it('distinguishes malformed, oversized and unsupported requests without touching storage', async () => {
    const app = createApp(storePath);
    await request(app).post('/api/tracks').type('json').send('{').expect(400);
    await request(app).post('/api/tracks').send({ title: 'x'.repeat(110_000) }).expect(413);
    await request(app).post('/api/tracks').type('text').send(JSON.stringify(song)).expect(415);
    await request(app).post('/api/tracks').set('Content-Type', 'application/json; charset=latin1').send('{}').expect(415);
    await request(app).post(voteUrl).type('text').send('invalid').expect(415);
    await request(app).delete(voteUrl).type('json').send('{').expect(400);
    await request(app).post('/api/tracks/%E0/vote').expect(400);
    expect(await fs.readdir(tempDir)).toEqual([]);
  });
});
