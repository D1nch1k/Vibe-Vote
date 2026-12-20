import { createTrack, fetchTracks, voteTrack } from '../api/tracksApi';
import { sortTracks } from '../shared/sortTracks';
import type { CreateTrackDto, TrackItem } from '../shared/types';

const CREATE = Symbol('create');

export interface PendingState {
  submitting: boolean;
  voting: ReadonlySet<string>;
}

export interface TrackSyncHandlers {
  onQueue: (tracks: TrackItem[]) => void;
  onLoadError: (message: string | null) => void;
  onActionError: (message: string | null) => void;
  onLoading: (loading: boolean) => void;
  onPending: (pending: PendingState) => void;
}

function upsertTrack(tracks: TrackItem[], updated: TrackItem, append: boolean): TrackItem[] {
  const exists = tracks.some((track) => track.id === updated.id);
  if (append && !exists) return [...tracks, updated];
  return tracks.map((track) => track.id === updated.id ? updated : track);
}

export class TrackSync {
  private queue: TrackItem[] | null = null;
  private read: AbortController | null = null;
  private version = 0;
  private refreshQueued = false;
  private readonly writes = new Map<string | symbol, AbortController>();
  private disposed = false;

  constructor(private readonly handlers: TrackSyncHandlers) {}

  async loadTracks(): Promise<void> {
    if (this.disposed) return;
    if (this.read) {
      this.refreshQueued = true;
      return;
    }

    const controller = new AbortController();
    const startVersion = this.version;
    this.read = controller;
    this.handlers.onLoading(true);

    try {
      const tracks = await fetchTracks(controller.signal);
      if (this.disposed || controller.signal.aborted || this.read !== controller) return;
      if (this.version !== startVersion) return;
      this.version += 1;
      this.queue = sortTracks(tracks);
      this.handlers.onQueue(this.queue);
      this.handlers.onLoadError(null);
    } catch (error) {
      if (this.disposed || controller.signal.aborted || this.read !== controller) return;
      if (this.version === startVersion) {
        this.handlers.onLoadError(error instanceof Error ? error.message : 'Не удалось загрузить очередь');
      }
    } finally {
      if (this.read === controller) {
        this.read = null;
        this.handlers.onLoading(false);
        if (this.refreshQueued && !this.disposed) {
          this.refreshQueued = false;
          void this.loadTracks();
        }
      }
    }
  }

  private async mutate(key: string | symbol, send: (signal: AbortSignal) => Promise<TrackItem>): Promise<boolean> {
    if (this.disposed || this.queue === null || this.writes.has(key)) return false;

    const controller = new AbortController();
    this.writes.set(key, controller);
    this.notifyPending();
    this.handlers.onActionError(null);

    try {
      const updated = await send(controller.signal);
      if (this.disposed || controller.signal.aborted) return false;
      this.version += 1;
      this.queue = sortTracks(upsertTrack(this.queue ?? [], updated, key === CREATE));
      this.handlers.onQueue(this.queue);
      return true;
    } catch (error) {
      if (!this.disposed && !controller.signal.aborted) {
        this.handlers.onActionError(error instanceof Error ? error.message : 'Не удалось обновить очередь');
      }
      return false;
    } finally {
      if (this.writes.get(key) === controller) this.writes.delete(key);
      if (!this.disposed) {
        this.notifyPending();
        this.refreshAfterWrite();
      }
    }
  }

  private refreshAfterWrite(): void {
    const inFlight = this.read;
    if (inFlight) {
      this.read = null;
      inFlight.abort();
    }
    this.refreshQueued = false;
    void this.loadTracks();
  }

  private notifyPending(): void {
    const voting = new Set<string>();
    for (const key of this.writes.keys()) {
      if (typeof key === 'string') voting.add(key);
    }
    this.handlers.onPending({ submitting: this.writes.has(CREATE), voting });
  }

  createTrack(dto: CreateTrackDto): Promise<boolean> {
    return this.mutate(CREATE, (signal) => createTrack(dto, signal));
  }

  toggleVote(track: TrackItem): Promise<boolean> {
    return this.mutate(track.id, async (signal) => {
      const response = await voteTrack(track.id, track.votedByMe ? 'DELETE' : 'POST', signal);
      return response.track;
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.refreshQueued = false;
    this.read?.abort();
    this.read = null;
    for (const controller of this.writes.values()) controller.abort();
    this.writes.clear();
  }
}
