import crypto from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { GENRE_MAX_LENGTH, type ApiError, type CreateTrackDto, type TrackItem, type VoteResponse } from '../shared/types';
import { sortTracks } from '../shared/sortTracks';
import { guestId } from './guest';
import { readTracks, updateTracks, type StoredTrack } from './store';

const MAX_TITLE_LENGTH = 80;
const MAX_ARTIST_LENGTH = 60;

function publicTrack(track: StoredTrack, guest: string): TrackItem {
  const { id, title, artist, genre, votes, createdAt, voterIds = [] } = track;
  return { id, title, artist, genre, votes, createdAt, votedByMe: voterIds.includes(guest) };
}

function normalized(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function createApp(storePath: string): Express {
  const app = express();
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'];
    if (hasBody && !req.is('application/json')) {
      res.status(415).json({ error: 'Тело запроса должно быть в формате application/json' });
      return;
    }
    next();
  });
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/tracks', async (req: Request, res: Response<TrackItem[] | ApiError>, next: NextFunction) => {
    try {
      const guest = guestId(req, res);
      const tracks = await readTracks(storePath);
      res.json(sortTracks(tracks.map((track) => publicTrack(track, guest))));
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

      const guest = guestId(req, res);
      const newTrack: StoredTrack = {
        id: crypto.randomUUID(),
        title,
        artist,
        genre,
        votes: 0,
        createdAt: new Date().toISOString(),
      };

      const titleKey = normalized(title);
      const artistKey = normalized(artist);
      const created = await updateTracks(storePath, (tracks) => {
        if (tracks.some((track) => normalized(track.title) === titleKey && normalized(track.artist) === artistKey)) {
          return { tracks, result: false };
        }
        return { tracks: [...tracks, newTrack], result: true };
      });

      if (!created) {
        res.status(409).json({ error: 'Этот трек уже есть в очереди' });
        return;
      }
      res.status(201).json(publicTrack(newTrack, guest));
    } catch (error) {
      next(error);
    }
  });

  async function changeVote(req: Request, res: Response<VoteResponse | ApiError>, next: NextFunction) {
    try {
      const guest = guestId(req, res);
      const add = req.method === 'POST';
      const result = await updateTracks<StoredTrack | 404 | 409>(storePath, (tracks) => {
        const existing = tracks.find((track) => track.id === req.params.id);
        if (!existing) return { tracks, result: 404 };
        const voters = existing.voterIds ?? [];
        if (voters.includes(guest) === add) return { tracks, result: 409 };

        // Historical votes have no owner and are never eligible for withdrawal.
        const updated: StoredTrack = {
          ...existing,
          votes: existing.votes + (add ? 1 : -1),
          voterIds: add ? [...voters, guest] : voters.filter((id) => id !== guest),
        };
        if (!Number.isSafeInteger(updated.votes)) throw new Error('Переполнение счётчика голосов');
        return { tracks: tracks.map((track) => track === existing ? updated : track), result: updated };
      });

      if (result === 404) {
        res.status(404).json({ error: 'Трек не найден' });
        return;
      }
      if (result === 409) {
        res.status(409).json({ error: add ? 'Вы уже голосовали за этот трек' : 'У вас нет голоса за этот трек' });
        return;
      }
      res.json({ track: publicTrack(result, guest) });
    } catch (error) {
      next(error);
    }
  }
  app.route('/api/tracks/:id/vote').post(changeVote).delete(changeVote);

  app.use((err: unknown, req: Request, res: Response<ApiError>, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err instanceof Error && 'status' in err ? err.status : undefined;
    if (status === 400) {
      res.status(400).json({ error: err instanceof SyntaxError ? 'Некорректный JSON в теле запроса' : 'Некорректный запрос' });
      return;
    }
    if (status === 413) {
      res.status(413).json({ error: 'Слишком большой объём данных' });
      return;
    }
    if (status === 415) {
      res.status(415).json({ error: 'Неподдерживаемая кодировка запроса' });
      return;
    }
    const code = err instanceof Error && 'code' in err ? err.code : undefined;
    const reason = typeof code === 'string' && /^E[A-Z0-9_]{1,30}$/.test(code) ? code :
      err instanceof SyntaxError ? 'InvalidStoreJSON' : 'InternalError';
    console.error('VibeVote API 500', { method: req.method, reason });
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  });

  return app;
}
