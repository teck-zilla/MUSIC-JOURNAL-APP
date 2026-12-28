import {
  MOOD_VALUES,
  moodLabelFor,
  type MoodValue,
} from '../entry-constants';
import { WHY_DEFAULT_FALLBACK, WHY_MAX_WORDS } from './config';

export type AllowedSongSource = 'ITUNES' | 'OFFLINE_SEED';

export type PublicSongForEmbedding = {
  source: 'ITUNES' | 'OFFLINE_SEED' | 'MANUAL';
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  releaseYear: number | null;
};

export type TopMoodShare = {
  mood: MoodValue;
  percent: number;
};

// Fixed allow-list shape matching PRD 8.6.3 (AI-3, AI-4, AI-5, AI-6).
// Never add note, custom context, displayName, manual song text, report note, demo handle, email, userId, or entryId.
export type WhyFacts = Readonly<{
  song_title: string;
  artist: string;
  genre: string;
  song_moods: readonly MoodValue[];
  your_top_moods: readonly TopMoodShare[];
  your_average_rating_in_this_genre: number | null;
  match_count: number;
  similar_liked_song: Readonly<{ title: string; artist: string }> | null;
}>;

export type BuildWhyFactsInput = {
  song: {
    source: 'ITUNES' | 'OFFLINE_SEED' | 'MANUAL';
    title: string;
    artist: string;
    genre: string | null;
  };
  songMoods: ReadonlyArray<MoodValue>;
  topMoods: ReadonlyArray<TopMoodShare>;
  averageRatingInGenre: number | null;
  matchCount: number;
  similarLikedSong: {
    source: 'ITUNES' | 'OFFLINE_SEED' | 'MANUAL';
    title: string;
    artist: string;
  } | null;
};

const MOOD_SET = new Set<string>(MOOD_VALUES);

function isAllowedSource(
  source: 'ITUNES' | 'OFFLINE_SEED' | 'MANUAL',
): source is AllowedSongSource {
  return source === 'ITUNES' || source === 'OFFLINE_SEED';
}

// AI-2: Embed only public song fields from ITUNES or OFFLINE_SEED; never MANUAL songs.
export function buildEmbeddingText(song: PublicSongForEmbedding): string {
  if (!isAllowedSource(song.source)) {
    throw new Error('Manual songs must never be embedded');
  }
  const title = song.title.trim();
  const artist = song.artist.trim();
  const album = song.album?.trim() || 'Unknown';
  const genre = song.genre?.trim() || 'Unknown';
  const year = song.releaseYear ? String(song.releaseYear) : 'Unknown';
  return `${title} by ${artist}. Album: ${album}. Genre: ${genre}. Year: ${year}.`;
}

// AI-3: Allow-list constructor returning ONLY the 8 PRD 8.6.3 fields.
export function buildWhyFacts(input: BuildWhyFactsInput): WhyFacts {
  if (!isAllowedSource(input.song.source)) {
    throw new Error('Manual songs must never be sent to the AI model');
  }

  const safeSongMoods = Array.from(
    new Set(input.songMoods.filter((m) => MOOD_SET.has(m))),
  );

  const safeTopMoods = input.topMoods
    .filter((item) => MOOD_SET.has(item.mood))
    .slice(0, 3)
    .map((item) => ({
      mood: item.mood,
      percent: Math.max(0, Math.min(100, Math.round(item.percent))),
    }));

  const safeAvg =
    input.averageRatingInGenre !== null &&
    Number.isFinite(input.averageRatingInGenre)
      ? Math.round(input.averageRatingInGenre * 10) / 10
      : null;

  const safeMatchCount =
    Number.isFinite(input.matchCount) && input.matchCount > 0
      ? Math.floor(input.matchCount)
      : 0;

  // Never include a MANUAL song in similar_liked_song (ai-boundary.md, AI-5).
  const safeSimilar =
    input.similarLikedSong && isAllowedSource(input.similarLikedSong.source)
      ? {
          title: input.similarLikedSong.title.trim(),
          artist: input.similarLikedSong.artist.trim(),
        }
      : null;

  return {
    song_title: input.song.title.trim(),
    artist: input.song.artist.trim(),
    genre: input.song.genre?.trim() || 'Unknown',
    song_moods: safeSongMoods,
    your_top_moods: safeTopMoods,
    your_average_rating_in_this_genre: safeAvg,
    match_count: safeMatchCount,
    similar_liked_song: safeSimilar,
  };
}

export function formatWhyFactsUserMessage(facts: WhyFacts): string {
  const songMoodsText =
    facts.song_moods.length > 0
      ? facts.song_moods.map(moodLabelFor).join(', ')
      : 'none';
  const topMoodsText =
    facts.your_top_moods.length > 0
      ? facts.your_top_moods
          .map((item) => `${moodLabelFor(item.mood)} (${item.percent}%)`)
          .join(', ')
      : 'none';
  const avgText =
    facts.your_average_rating_in_this_genre !== null
      ? String(facts.your_average_rating_in_this_genre)
      : 'none';
  const similarText = facts.similar_liked_song
    ? `${facts.similar_liked_song.title} by ${facts.similar_liked_song.artist}`
    : 'none';

  return [
    'FACTS',
    `song_title: ${facts.song_title}`,
    `artist: ${facts.artist}`,
    `genre: ${facts.genre}`,
    `song_moods: ${songMoodsText}`,
    `your_top_moods: ${topMoodsText}`,
    `your_average_rating_in_this_genre: ${avgText}`,
    `match_count: ${facts.match_count}`,
    `similar_liked_song: ${similarText}`,
  ].join('\n');
}

// PRD 8.6.5 & FR-29: Accept only one sentence, <= 25 words, no quotation marks, links, or @ signs.
export function validateWhySentence(raw: string): string | null {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  if (/["'`“”‘’]/.test(cleaned)) return null;
  if (/@/.test(cleaned)) return null;
  if (/(https?:\/\/|www\.)/i.test(cleaned)) return null;
  if (/[\r\n]/.test(raw.trim())) return null;

  const words = cleaned.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > WHY_MAX_WORDS) return null;

  // Reject multi-sentence outputs (more than one sentence-ending punctuation mark).
  const withoutDecimalDots = cleaned.replace(/\d+\.\d+/g, '0');
  const sentenceEndings = withoutDecimalDots.match(/[.!?]+/g) ?? [];
  if (sentenceEndings.length > 1) return null;

  return cleaned;
}

// FR-29 & PRD 8.6.4 exact fallback template strings.
export function formatWhyFallbackSentence(facts: WhyFacts): string {
  const primaryMood =
    facts.song_moods[0] ?? facts.your_top_moods[0]?.mood ?? null;
  const avg = facts.your_average_rating_in_this_genre;
  if (
    facts.match_count > 0 &&
    primaryMood &&
    facts.genre !== 'Unknown' &&
    avg !== null
  ) {
    return `You rated ${facts.match_count} ${moodLabelFor(primaryMood).toLowerCase()} songs in ${facts.genre} ${avg} stars on average.`;
  }
  return WHY_DEFAULT_FALLBACK;
}
