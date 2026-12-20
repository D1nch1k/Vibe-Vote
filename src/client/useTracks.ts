import { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateTrackDto, TrackItem } from '../shared/types';
import { TrackSync, type PendingState } from './trackSync';

const POLL_MS = 5000;

const EMPTY_PENDING: PendingState = { submitting: false, voting: new Set() };

export function useTracks() {
  const [queue, setQueue] = useState<TrackItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<PendingState>(EMPTY_PENDING);
  const syncRef = useRef<TrackSync | null>(null);

  useEffect(() => {
    const sync = new TrackSync({
      onQueue: setQueue,
      onLoadError: setLoadError,
      onActionError: setActionError,
      onLoading: setLoading,
      onPending: setPending,
    });
    syncRef.current = sync;
    void sync.loadTracks();
    const timer = window.setInterval(() => void sync.loadTracks(), POLL_MS);
    return () => {
      window.clearInterval(timer);
      sync.dispose();
      if (syncRef.current === sync) syncRef.current = null;
    };
  }, []);

  const loadTracks = useCallback(() => syncRef.current?.loadTracks() ?? Promise.resolve(), []);

  return {
    tracks: queue ?? [],
    ready: queue !== null,
    isLoading: loading,
    loadError,
    loadTracks,
    actionError,
    setActionError,
    isSubmitting: pending.submitting,
    isVoting: (id: string) => pending.voting.has(id),
    addTrack: (dto: CreateTrackDto) => syncRef.current?.createTrack(dto) ?? Promise.resolve(false),
    toggleVote: (track: TrackItem) => syncRef.current?.toggleVote(track) ?? Promise.resolve(false),
  };
}
