import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { GENRE_FALLBACK, GENRE_MAX_LENGTH, type TrackItem } from '../src/shared/types';

describe('VibeVote API', () => {
  let tempDir = '';
  let storePath = '';

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibevote-test-'));
    storePath = path.join(tempDir, 'store.json');
  });

  afterEach(async () => {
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
      .send({ title: 'Midnight City', artist: 'M83', genre: '  Electronic  ' })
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
  });
});
