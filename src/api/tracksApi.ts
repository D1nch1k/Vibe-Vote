import type { ApiError, CreateTrackDto, TrackItem, VoteResponse } from '../shared/types';

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as Partial<ApiError>;
    if (typeof data.error === 'string' && data.error.trim().length > 0) {
      return data.error;
    }
  } catch {
    // Ignore non-JSON error bodies and fall back to status text.
  }

  return response.statusText ? `${fallback} (${response.status} ${response.statusText})` : fallback;
}

export async function fetchTracks(): Promise<TrackItem[]> {
  const response = await fetch('/api/tracks');
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Не удалось загрузить список треков'));
  }
  return (await response.json()) as TrackItem[];
}

export async function createTrack(dto: CreateTrackDto): Promise<TrackItem> {
  const response = await fetch('/api/tracks', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(dto),
  });

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Не удалось добавить трек'));
  }

  return (await response.json()) as TrackItem;
}

export async function voteTrack(id: string, userId: string): Promise<VoteResponse> {
  const response = await fetch(`/api/tracks/${encodeURIComponent(id)}/vote`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-user-id': userId,
    },
    body: JSON.stringify({ userId }),
  });

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Не удалось учесть голос'));
  }

  return (await response.json()) as VoteResponse;
}
