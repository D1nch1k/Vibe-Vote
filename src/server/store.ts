import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeGenre, type TrackItem } from '../shared/types';

export const INITIAL_TRACKS: TrackItem[] = [
  {
    id: 'seed-1',
    title: 'Midnight City',
    artist: 'M83',
    genre: 'Electronic',
    votes: 8,
    createdAt: '2026-01-10T10:00:00.000Z',
  },
  {
    id: 'seed-2',
    title: 'Veridis Quo',
    artist: 'Daft Punk',
    genre: 'Electronic',
    votes: 5,
    createdAt: '2026-01-10T10:05:00.000Z',
  },
  {
    id: 'seed-3',
    title: 'Resonance',
    artist: 'HOME',
    genre: 'Electronic',
    votes: 3,
    createdAt: '2026-01-10T10:10:00.000Z',
  },
  {
    id: 'seed-4',
    title: 'Sunset Lover',
    artist: 'Petit Biscuit',
    genre: 'Indie',
    votes: 1,
    createdAt: '2026-01-10T10:15:00.000Z',
  },
];

const storeQueues = new Map<string, Promise<unknown>>();
let tempFileCounter = 0;

function enqueueStoreTask<T>(storePath: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(storePath);
  const previous = storeQueues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);

  storeQueues.set(
    key,
    next.then(
      () => undefined,
      () => undefined
    )
  );

  return next;
}

async function writeTracksAtomic(storePath: string, tracks: TrackItem[]): Promise<void> {
  const dir = path.dirname(storePath);
  await fs.mkdir(dir, { recursive: true });

  tempFileCounter += 1;
  const tempPath = `${storePath}.${process.pid}.${tempFileCounter}.tmp`;
  const payload = `${JSON.stringify(tracks, null, 2)}\n`;

  try {
    await fs.writeFile(tempPath, payload, 'utf8');
    await fs.rename(tempPath, storePath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => {});
    throw error;
  }
}

function normalizeStoredTrack(raw: unknown): TrackItem | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const candidate = raw as Partial<Record<keyof TrackItem, unknown>>;
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.title !== 'string' ||
    typeof candidate.artist !== 'string' ||
    typeof candidate.votes !== 'number' ||
    typeof candidate.createdAt !== 'string'
  ) {
    return null;
  }
  return {
    id: candidate.id,
    title: candidate.title,
    artist: candidate.artist,
    genre: normalizeGenre(candidate.genre),
    votes: candidate.votes,
    createdAt: candidate.createdAt,
  };
}

async function readOrInitUnlocked(storePath: string): Promise<TrackItem[]> {
  try {
    const raw = await fs.readFile(storePath, 'utf8');
    if (raw.trim().length === 0) {
      await writeTracksAtomic(storePath, INITIAL_TRACKS);
      return [...INITIAL_TRACKS];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('Формат хранилища повреждён: ожидался массив треков');
    }
    return parsed
      .map(normalizeStoredTrack)
      .filter((track): track is TrackItem => track !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeTracksAtomic(storePath, INITIAL_TRACKS);
      return [...INITIAL_TRACKS];
    }
    throw error;
  }
}

export function readTracks(storePath: string): Promise<TrackItem[]> {
  return enqueueStoreTask(storePath, () => readOrInitUnlocked(storePath));
}

export function updateTracks<T>(
  storePath: string,
  updater: (tracks: TrackItem[]) => { tracks: TrackItem[]; result: T } | Promise<{ tracks: TrackItem[]; result: T }>
): Promise<T> {
  return enqueueStoreTask(storePath, async () => {
    const current = await readOrInitUnlocked(storePath);
    const { tracks, result } = await updater(current);
    if (tracks !== current) {
      await writeTracksAtomic(storePath, tracks);
    }
    return result;
  });
}
