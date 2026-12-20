import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GENRE_MAX_LENGTH, normalizeGenre, type TrackItem } from '../shared/types';

export interface StoredTrack extends Omit<TrackItem, 'votedByMe'> {
  voterIds?: string[];
}

export const INITIAL_TRACKS: StoredTrack[] = [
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

async function writeTracksAtomic(storePath: string, tracks: StoredTrack[], initialize = false): Promise<void> {
  const dir = path.dirname(storePath);
  await fs.mkdir(dir, { recursive: true });

  const tempPath = `${storePath}.${randomUUID()}.tmp`;
  const payload = `${JSON.stringify(tracks, null, 2)}\n`;

  try {
    if (!initialize) {
      await fs.copyFile(storePath, tempPath, fs.constants.COPYFILE_EXCL);
      await fs.rename(tempPath, `${storePath}.bak`);
    }
    await fs.writeFile(tempPath, payload, { flag: 'wx', mode: 0o600 });
    if (initialize) {
      // Link exclusively: never replace a file that appeared after ENOENT.
      await fs.link(tempPath, storePath);
    } else {
      await fs.rename(tempPath, storePath);
    }
  } finally {
    await fs.rm(tempPath, { force: true });
  }
}

function normalizeStoredTrack(raw: unknown): StoredTrack {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Повреждённая запись трека');
  }
  const candidate = raw as Partial<Record<keyof StoredTrack, unknown>>;
  const { voterIds = [], genre } = candidate;
  if (
    typeof candidate.id !== 'string' || !candidate.id.trim() ||
    typeof candidate.title !== 'string' || !candidate.title.trim() ||
    typeof candidate.artist !== 'string' || !candidate.artist.trim() ||
    (genre !== undefined && (typeof genre !== 'string' || !genre.trim() || genre.trim().length > GENRE_MAX_LENGTH)) ||
    typeof candidate.createdAt !== 'string' || !Number.isFinite(Date.parse(candidate.createdAt)) ||
    typeof candidate.votes !== 'number' || !Number.isSafeInteger(candidate.votes) ||
    !Array.isArray(voterIds) || voterIds.length > candidate.votes ||
    !voterIds.every((id: unknown) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)) ||
    new Set(voterIds).size !== voterIds.length
  ) {
    throw new Error('Повреждённая запись трека');
  }
  return {
    ...raw,
    id: candidate.id,
    title: candidate.title,
    artist: candidate.artist,
    genre: normalizeGenre(genre),
    votes: candidate.votes,
    voterIds,
    createdAt: candidate.createdAt,
  };
}

async function readOrInitUnlocked(storePath: string): Promise<StoredTrack[]> {
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(storePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeTracksAtomic(storePath, INITIAL_TRACKS, true);
      return [...INITIAL_TRACKS];
    }
    throw error;
  }
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error('Формат хранилища повреждён: ожидался массив треков');
  }
  const tracks = parsed.map(normalizeStoredTrack);
  if (new Set(tracks.map(({ id }) => id)).size !== tracks.length) {
    throw new Error('Повторяющийся идентификатор трека');
  }
  return tracks;
}

export function readTracks(storePath: string): Promise<StoredTrack[]> {
  return enqueueStoreTask(storePath, () => readOrInitUnlocked(storePath));
}

type StoreUpdate<T> = { tracks: StoredTrack[]; result: T };

export function updateTracks<T>(
  storePath: string,
  updater: (tracks: StoredTrack[]) => StoreUpdate<T> | Promise<StoreUpdate<T>>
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
