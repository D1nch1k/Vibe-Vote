import type { ApiError, CreateTrackDto, TrackItem, VoteResponse } from '../shared/types';

const REQUEST_TIMEOUT_MS = 5000;

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

function abortedError(): Error {
  const error = new Error('Запрос отменён');
  error.name = 'AbortError';
  return error;
}

function requestWithDeadline(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortedError());
      return;
    }

    const controller = new AbortController();
    let settled = false;

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      callback();
    };

    const onAbort = () => {
      controller.abort();
      finish(() => reject(abortedError()));
    };

    const timer = setTimeout(() => {
      controller.abort();
      finish(() => reject(new Error('Время ожидания ответа сервера истекло')));
    }, REQUEST_TIMEOUT_MS);

    signal.addEventListener('abort', onAbort, { once: true });

    fetch(url, { ...init, signal: controller.signal }).then(
      (response) => finish(() => resolve(response)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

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

async function throwResponseError(response: Response, fallback: string): Promise<never> {
  throw new ApiRequestError(await parseErrorMessage(response, fallback), response.status);
}

export async function fetchTracks(signal: AbortSignal): Promise<TrackItem[]> {
  const response = await requestWithDeadline('/api/tracks', { cache: 'no-store' }, signal);
  if (!response.ok) await throwResponseError(response, 'Не удалось загрузить список треков');
  return (await response.json()) as TrackItem[];
}

export async function createTrack(dto: CreateTrackDto, signal: AbortSignal): Promise<TrackItem> {
  const response = await requestWithDeadline('/api/tracks', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(dto),
  }, signal);

  if (!response.ok) await throwResponseError(response, 'Не удалось добавить трек');
  return (await response.json()) as TrackItem;
}

export async function voteTrack(id: string, method: 'POST' | 'DELETE', signal: AbortSignal): Promise<VoteResponse> {
  const response = await requestWithDeadline(`/api/tracks/${encodeURIComponent(id)}/vote`, { method }, signal);

  if (!response.ok) await throwResponseError(response, 'Не удалось изменить голос');
  return (await response.json()) as VoteResponse;
}
