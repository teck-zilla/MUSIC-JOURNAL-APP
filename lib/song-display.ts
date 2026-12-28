export type SongSourceValue = 'ITUNES' | 'OFFLINE_SEED' | 'MANUAL';

export const MIN_PREVIEW_PLAY_MS = 5000;
export const MANUAL_SONG_MAX_LENGTH = 200;

export function shouldRecordPreviewPlay(playedMs: number): boolean {
  return Number.isFinite(playedMs) && playedMs >= MIN_PREVIEW_PLAY_MS;
}

export type SongSearchResult = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  artworkUrl: string | null;
  previewUrl: string | null;
  trackViewUrl: string | null;
  source: SongSourceValue;
};

export type SongDetail = SongSearchResult & {
  genre: string | null;
  releaseYear: number | null;
  durationMs: number | null;
  artworkUrl600: string | null;
};

export function isSafeExternalUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

// Apple CDN artwork URLs end with /100x100bb.jpg (or similar); load 600x600 on the detail view only (FR-12).
export function toArtworkUrl600(artworkUrl: string | null): string | null {
  if (!artworkUrl || !isSafeExternalUrl(artworkUrl)) return null;
  return artworkUrl.replace(/\/\d+x\d+(bb)?(\.[a-zA-Z0-9]+)(\?.*)?$/, '/600x600$1$2$3');
}

export function formatDurationMs(durationMs: number | null): string | null {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) {
    return null;
  }
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
