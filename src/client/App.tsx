import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createTrack, fetchTracks, voteTrack } from '../api/tracksApi';
import { GENRE_MAX_LENGTH, GENRE_SUGGESTIONS, type TrackItem } from '../shared/types';

const USER_ID_STORAGE_KEY = 'vibevote_user_id';

function getOrCreateUserId(): string {
  try {
    const existing = window.localStorage.getItem(USER_ID_STORAGE_KEY);
    if (existing && existing.trim().length > 0) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `user-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(USER_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `user-${Date.now()}`;
  }
}

function sortTracks(tracks: TrackItem[]): TrackItem[] {
  return [...tracks].sort((a, b) => {
    if (b.votes !== a.votes) {
      return b.votes - a.votes;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

function pluralizeRu(count: number, forms: [string, string, string]): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 19) {
    return forms[2];
  }
  if (mod10 === 1) {
    return forms[0];
  }
  if (mod10 >= 2 && mod10 <= 4) {
    return forms[1];
  }
  return forms[2];
}

function formatRank(index: number): string {
  return String(index + 1).padStart(2, '0');
}

export function App() {
  const [tracks, setTracks] = useState<TrackItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [genre, setGenre] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [votingId, setVotingId] = useState<string | null>(null);
  const [flashedId, setFlashedId] = useState<string | null>(null);

  const [userId] = useState<string>(() => getOrCreateUserId());
  const flashTimerRef = useRef<number | null>(null);

  const loadTracks = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await fetchTracks();
      setTracks(sortTracks(data));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Не удалось загрузить очередь');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTracks();
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, [loadTracks]);

  const trimmedTitle = title.trim();
  const trimmedArtist = artist.trim();
  const trimmedGenre = genre.trim();
  const canSubmit =
    trimmedTitle.length > 0 && trimmedArtist.length > 0 && trimmedGenre.length > 0 && !isSubmitting;

  const handleCreateTrack = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (trimmedTitle.length === 0 || trimmedArtist.length === 0 || trimmedGenre.length === 0) {
      setActionError('Заполните название трека, исполнителя и жанр');
      return;
    }

    setIsSubmitting(true);
    setActionError(null);

    try {
      const created = await createTrack({ title: trimmedTitle, artist: trimmedArtist, genre: trimmedGenre });
      setTracks((prev) => sortTracks([...prev, created]));
      setTitle('');
      setArtist('');
      setGenre('');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Не удалось добавить трек');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVote = async (id: string) => {
    if (votingId !== null) {
      return;
    }

    setVotingId(id);
    setActionError(null);

    try {
      const { track: updated } = await voteTrack(id, userId);
      setTracks((prev) => sortTracks(prev.map((item) => (item.id === updated.id ? updated : item))));

      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      setFlashedId(id);
      flashTimerRef.current = window.setTimeout(() => {
        setFlashedId(null);
      }, 450);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Не удалось проголосовать');
    } finally {
      setVotingId(null);
    }
  };

  const totalVotes = tracks.reduce((sum, track) => sum + track.votes, 0);

  return (
    <div className="page">
      <main className="container">
        <header className="header">
          <div className="brand">
            <svg className="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <rect x="1" y="1" width="30" height="30" rx="7" fill="#FFFFFF" stroke="#E6E4DD" strokeWidth="1.5" />
              <rect x="7" y="14" width="3.5" height="9" rx="1.75" fill="#171614" />
              <rect x="14.25" y="8" width="3.5" height="15" rx="1.75" fill="#E85A2A" />
              <rect x="21.5" y="11" width="3.5" height="12" rx="1.75" fill="#171614" />
            </svg>
            <div>
              <h1 className="brand-title">VibeVote</h1>
              <p className="brand-subtitle">Очередь треков и живое голосование</p>
            </div>
          </div>

          <div className="stats" aria-live="polite">
            <span>
              <span className="stats-value">{tracks.length}</span>{' '}
              {pluralizeRu(tracks.length, ['трек', 'трека', 'треков'])}
            </span>
            <span className="stats-dot" aria-hidden="true">
              ·
            </span>
            <span>
              <span className="stats-value">{totalVotes}</span>{' '}
              {pluralizeRu(totalVotes, ['голос', 'голоса', 'голосов'])}
            </span>
          </div>
        </header>

        <section className="composer" aria-label="Добавить трек в очередь">
          <form className="composer-row" onSubmit={(event) => void handleCreateTrack(event)} noValidate>
            <div className="composer-field composer-field--title">
              <input
                className="input"
                type="text"
                name="title"
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (actionError) {
                    setActionError(null);
                  }
                }}
                placeholder="Название трека"
                aria-label="Название трека"
                maxLength={80}
                disabled={isSubmitting}
              />
            </div>

            <div className="composer-divider" aria-hidden="true" />

            <div className="composer-field">
              <input
                className="input"
                type="text"
                name="artist"
                value={artist}
                onChange={(event) => {
                  setArtist(event.target.value);
                  if (actionError) {
                    setActionError(null);
                  }
                }}
                placeholder="Исполнитель"
                aria-label="Исполнитель"
                maxLength={60}
                disabled={isSubmitting}
              />
            </div>

            <div className="composer-divider" aria-hidden="true" />

            <div className="composer-field composer-field--genre">
              <input
                className="input"
                type="text"
                name="genre"
                list="genre-suggestions"
                value={genre}
                onChange={(event) => {
                  setGenre(event.target.value);
                  if (actionError) {
                    setActionError(null);
                  }
                }}
                placeholder="Жанр"
                aria-label="Жанр"
                maxLength={GENRE_MAX_LENGTH}
                autoComplete="off"
                disabled={isSubmitting}
              />
              <datalist id="genre-suggestions">
                {GENRE_SUGGESTIONS.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </div>

            <button className="submit-btn" type="submit" disabled={!canSubmit}>
              {isSubmitting ? 'Добавление…' : 'Добавить'}
            </button>
          </form>

          {actionError && (
            <p className="form-error" role="alert">
              {actionError}
            </p>
          )}
        </section>

        {loadError && (
          <div className="error-banner" role="alert">
            <span>{loadError}</span>
            <button className="retry-btn" type="button" onClick={() => void loadTracks()}>
              Повторить
            </button>
          </div>
        )}

        {(!loadError || tracks.length > 0 || isLoading) && (
          <section className="queue-section" aria-label="Очередь треков">
            <div className="queue-surface">
              {isLoading ? (
                <div aria-busy="true" aria-label="Загрузка треков">
                  {[0, 1, 2, 3].map((item) => (
                    <div className="skeleton-row" key={item}>
                      <div className="skeleton-box skeleton-rank" />
                      <div className="skeleton-text">
                        <div className="skeleton-box skeleton-title" />
                        <div className="skeleton-box skeleton-artist" />
                      </div>
                      <div className="skeleton-box skeleton-btn" />
                    </div>
                  ))}
                </div>
              ) : tracks.length === 0 && !loadError ? (
                <div className="empty-state">Очередь пока пуста. Добавьте первый трек в форме выше.</div>
              ) : (
                <ol className="queue-list">
                  {tracks.map((track, index) => {
                    const isVoting = votingId === track.id;
                    const isFlashed = flashedId === track.id;

                    return (
                      <li
                        key={track.id}
                        className={`queue-row${isFlashed ? ' queue-row--flash' : ''}`}
                      >
                        <span className="track-rank">{formatRank(index)}</span>
                        <div className="track-info">
                          <div className="track-title">{track.title}</div>
                          <div className="track-meta">
                            <span className="track-artist">{track.artist}</span>
                            <span className="track-genre">{track.genre}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`vote-btn${isFlashed ? ' vote-btn--active' : ''}`}
                          onClick={() => void handleVote(track.id)}
                          disabled={votingId !== null}
                          aria-label={`Проголосовать за ${track.title} (${track.votes})`}
                        >
                          <svg className="vote-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                            <path
                              d="M6 2.25L10 6.75H2L6 2.25Z"
                              fill="currentColor"
                            />
                          </svg>
                          <span>{isVoting ? '…' : track.votes}</span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
