import type { TrackItem } from './types';

export function sortTracks(tracks: readonly TrackItem[]): TrackItem[] {
  return [...tracks].sort((a, b) => b.votes - a.votes || a.createdAt.localeCompare(b.createdAt));
}
