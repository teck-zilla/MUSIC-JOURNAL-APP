import type { MoodValue } from './entry-constants';

// PRD 6.5.1 genre-to-mood table. Match is case-insensitive on iTunes primaryGenreName.
const GENRE_TO_MOODS: Readonly<Record<string, readonly MoodValue[]>> = {
  pop: ['ENERGETIC', 'EUPHORIC'],
  'hip-hop/rap': ['HYPE', 'ENERGETIC'],
  'r&b/soul': ['CHILL', 'NOSTALGIC'],
  rock: ['ENERGETIC', 'HYPE'],
  alternative: ['MELANCHOLIC', 'NOSTALGIC'],
  electronic: ['EUPHORIC', 'ENERGETIC'],
  dance: ['EUPHORIC', 'HYPE'],
  jazz: ['CHILL', 'FOCUSED'],
  classical: ['FOCUSED', 'CHILL'],
  ambient: ['CHILL', 'FOCUSED'],
  country: ['NOSTALGIC', 'CHILL'],
  latin: ['ENERGETIC', 'EUPHORIC'],
  reggae: ['CHILL', 'EUPHORIC'],
  african: ['ENERGETIC', 'EUPHORIC'],
  afrobeats: ['ENERGETIC', 'EUPHORIC'],
  afropop: ['ENERGETIC', 'EUPHORIC'],
  blues: ['MELANCHOLIC', 'NOSTALGIC'],
  'singer/songwriter': ['MELANCHOLIC', 'CHILL'],
  soundtrack: ['FOCUSED', 'NOSTALGIC'],
  gospel: ['EUPHORIC', 'NOSTALGIC'],
};

export function seedMoodsForGenre(genre: string | null | undefined): MoodValue[] {
  if (!genre) return [];
  const normalized = genre.trim().toLocaleLowerCase('en');
  const moods = GENRE_TO_MOODS[normalized];
  return moods ? [...moods] : [];
}
