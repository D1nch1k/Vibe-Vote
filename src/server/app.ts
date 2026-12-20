import crypto from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { GENRE_MAX_LENGTH, type ApiError, type CreateTrackDto, type TrackItem, type VoteResponse } from '../shared/types';
import { readTracks, updateTracks } from './store';

const MAX_TITLE_LENGTH = 80;
const MAX_ARTIST_LENGTH = 60;

function sortTracks(tracks: TrackItem[]): TrackItem[] {
  return [...tracks].sort((a, b) => {
    if (b.votes !== a.votes) {
      return b.votes - a.votes;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function createApp(storePath: string): Express {
  const app = express();
  app.use(express.json());

  app.get('/api/tracks', async (_req: Request, res: Response<TrackItem[] | ApiError>, next: NextFunction) => {
    try {
      const tracks = await readTracks(storePath);
      res.json(sortTracks(tracks));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/tracks', async (req: Request, res: Response<TrackItem | ApiError>, next: NextFunction) => {
    try {
      const body = req.body as Partial<CreateTrackDto> | undefined;
      const title = typeof body?.title === 'string' ? body.title.trim() : '';
      const artist = typeof body?.artist === 'string' ? body.artist.trim() : '';
      const genre = typeof body?.genre === 'string' ? body.genre.trim() : '';

      if (title.length === 0) {
        res.status(400).json({ error: 'Укажите название трека' });
        return;
      }
      if (title.length > MAX_TITLE_LENGTH) {
        res.status(400).json({ error: `Название не должно превышать ${MAX_TITLE_LENGTH} символов` });
        return;
      }
      if (artist.length === 0) {
        res.status(400).json({ error: 'Укажите исполнителя' });
        return;
      }
      if (artist.length > MAX_ARTIST_LENGTH) {
        res.status(400).json({ error: `Имя исполнителя не должно превышать ${MAX_ARTIST_LENGTH} символов` });
        return;
      }
      if (genre.length === 0) {
        res.status(400).json({ error: 'Укажите жанр' });
        return;
      }
      if (genre.length > GENRE_MAX_LENGTH) {
        res.status(400).json({ error: `Жанр не должен превышать ${GENRE_MAX_LENGTH} символов` });
        return;
      }

      const newTrack: TrackItem = {
        id: crypto.randomUUID(),
        title,
        artist,
        genre,
        votes: 0,
        createdAt: new Date().toISOString(),
      };

      const created = await updateTracks(storePath, (tracks) => ({
        tracks: [...tracks, newTrack],
        result: newTrack,
      }));

      res.status(201).json(created);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/tracks/:id/vote', async (req: Request, res: Response<VoteResponse | ApiError>, next: NextFunction) => {
    try {
      const rawId = req.params.id;
      const id = Array.isArray(rawId) ? rawId[0] : rawId;

      if (!id) {
        res.status(404).json({ error: 'Трек не найден' });
        return;
      }

      const updatedTrack = await updateTracks<TrackItem | null>(storePath, (tracks) => {
        const index = tracks.findIndex((item) => item.id === id);
        if (index === -1) {
          return { tracks, result: null };
        }

        const existing = tracks[index];
        if (!existing) {
          return { tracks, result: null };
        }

        const updated: TrackItem = {
          ...existing,
          votes: existing.votes + 1,
        };

        const nextTracks = [...tracks];
        nextTracks[index] = updated;
        return { tracks: nextTracks, result: updated };
      });

      if (!updatedTrack) {
        res.status(404).json({ error: 'Трек не найден' });
        return;
      }

      res.status(200).json({ track: updatedTrack });
    } catch (error) {
      next(error);
    }
  });

  app.use((err: unknown, _req: Request, res: Response<ApiError>, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Некорректный JSON в теле запроса' });
      return;
    }
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  });

  return app;
}
