export const GENRE_MAX_LENGTH = 32;
export const GENRE_FALLBACK = 'Other';
export const GENRE_SUGGESTIONS: readonly string[] = [
  'Electronic',
  'Rock',
  'Hip-Hop',
  'Indie',
  'Pop',
  'Jazz',
  'Classical',
];

export function normalizeGenre(value: unknown): string {
  if (typeof value !== 'string') {
    return GENRE_FALLBACK;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > GENRE_MAX_LENGTH) {
    return GENRE_FALLBACK;
  }
  return trimmed;
}

export interface TrackItem {
  id: string;
  title: string;
  artist: string;
  genre: string;
  votes: number;
  votedByMe: boolean;
  createdAt: string;
}

export interface CreateTrackDto {
  title: string;
  artist: string;
  genre: string;
}

export interface VoteResponse {
  track: TrackItem;
}

export interface ApiError {
  error: string;
}
