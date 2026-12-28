import type { SongSearchResult } from './song-display';

export const OFFLINE_CATALOGUE_URL = '/catalogue-lite.v1.json';
const OFFLINE_RESULT_LIMIT = 20;

export type OfflineCatalogueSong = SongSearchResult & {
  genre?: string | null;
};

let cachedCatalogue: OfflineCatalogueSong[] | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isOfflineCatalogueSong(value: unknown): value is OfflineCatalogueSong {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.artist === 'string' &&
    (value.album === null || typeof value.album === 'string') &&
    value.source === 'OFFLINE_SEED'
  );
}

export function filterOfflineCatalogue(
  songs: ReadonlyArray<OfflineCatalogueSong>,
  query: string,
): SongSearchResult[] {
  const needle = query.trim().toLocaleLowerCase('en');
  if (needle.length < 2) return [];

  const matches: SongSearchResult[] = [];
  for (const song of songs) {
    const haystack = `${song.title} ${song.artist} ${song.album ?? ''} ${song.genre ?? ''}`.toLocaleLowerCase('en');
    if (!haystack.includes(needle)) continue;
    matches.push({
      id: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      artworkUrl: null,
      previewUrl: null,
      trackViewUrl: null,
      source: 'OFFLINE_SEED',
    });
    if (matches.length >= OFFLINE_RESULT_LIMIT) break;
  }
  return matches;
}

export async function searchOfflineCatalogue(
  query: string,
): Promise<SongSearchResult[]> {
  if (!cachedCatalogue) {
    const response = await fetch(OFFLINE_CATALOGUE_URL, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error('Offline catalogue unavailable');
    }
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      throw new Error('Invalid offline catalogue');
    }
    cachedCatalogue = payload.filter(isOfflineCatalogueSong);
  }
  return filterOfflineCatalogue(cachedCatalogue, query);
}
