import { describe, expect, it } from 'vitest';

import { l2Normalize } from '../lib/ai/client';
import {
  WHY_DEFAULT_FALLBACK,
  WHY_MAX_WORDS,
} from '../lib/ai/config';
import {
  buildEmbeddingText,
  buildWhyFacts,
  formatWhyFallbackSentence,
  validateWhySentence,
} from '../lib/ai/facts';
import {
  minMaxScale,
  scoreDiscoverCandidates,
  topMoodsFromEntries,
} from '../lib/discover';
import { seedMoodsForGenre } from '../lib/genre-moods';

describe('genre to mood table (PRD 6.5.1)', () => {
  it('maps PRD genres case-insensitively and returns empty array for unknown genres', () => {
    expect(seedMoodsForGenre('Afrobeats')).toEqual(['ENERGETIC', 'EUPHORIC']);
    expect(seedMoodsForGenre('  hip-hop/rap ')).toEqual(['HYPE', 'ENERGETIC']);
    expect(seedMoodsForGenre('R&B/Soul')).toEqual(['CHILL', 'NOSTALGIC']);
    expect(seedMoodsForGenre('Soundtrack')).toEqual(['FOCUSED', 'NOSTALGIC']);
    expect(seedMoodsForGenre('Unlisted Experimental')).toEqual([]);
    expect(seedMoodsForGenre(null)).toEqual([]);
  });
});

describe('Discover scoring formula (FR-24, FR-26)', () => {
  it('scales equal values to 0.5 and applies 0.5*taste + 0.3*mood + 0.2*genre', () => {
    expect(minMaxScale([0.8, 0.8, 0.8])).toEqual([0.5, 0.5, 0.5]);
    const scaled = minMaxScale([0.2, 0.6, 1.0]);
    expect(scaled[0]).toBeCloseTo(0, 10);
    expect(scaled[1]).toBeCloseTo(0.5, 10);
    expect(scaled[2]).toBeCloseTo(1, 10);

    const ranked = scoreDiscoverCandidates(
      [
        {
          songId: 'low',
          similarity: 0.1,
          moods: ['MELANCHOLIC'],
          genre: 'Classical',
        },
        {
          songId: 'high',
          similarity: 0.9,
          moods: ['ENERGETIC'],
          genre: 'Afrobeats',
        },
      ],
      [
        { moods: ['ENERGETIC'], genre: 'Afrobeats', rating: 5 },
        { moods: ['ENERGETIC'], genre: 'Afrobeats', rating: 5 },
        { moods: ['CHILL'], genre: 'Classical', rating: 2 },
      ],
    );

    expect(ranked[0]?.songId).toBe('high');
    expect(ranked[0]?.score).toBeCloseTo(1, 5);
    expect(ranked[1]?.songId).toBe('low');
    expect(ranked[1]?.score).toBeCloseTo(0, 5);
  });

  it('extracts top 3 moods with integer percentages', () => {
    const top = topMoodsFromEntries([
      { moods: ['ENERGETIC', 'HYPE'] },
      { moods: ['ENERGETIC'] },
      { moods: ['CHILL'] },
    ]);
    expect(top[0]).toEqual({ mood: 'ENERGETIC', count: 2, percent: 50 });
    expect(top).toHaveLength(3);
  });
});

describe('AI facts, embedding text, and output validation (FR-29, AI-2 to AI-7)', () => {
  it('builds embedding text only for ITUNES and OFFLINE_SEED songs and rejects MANUAL', () => {
    expect(
      buildEmbeddingText({
        source: 'ITUNES',
        title: 'Essence',
        artist: 'Wizkid',
        album: 'Made in Lagos',
        genre: 'Afrobeats',
        releaseYear: 2020,
      }),
    ).toBe(
      'Essence by Wizkid. Album: Made in Lagos. Genre: Afrobeats. Year: 2020.',
    );

    expect(() =>
      buildEmbeddingText({
        source: 'MANUAL',
        title: 'My Private Track',
        artist: 'Me',
        album: null,
        genre: null,
        releaseYear: null,
      }),
    ).toThrow('Manual songs must never be embedded');
  });

  it('L2-normalizes vectors to unit length', () => {
    const unit = l2Normalize([3, 4]);
    expect(unit[0]).toBeCloseTo(0.6, 5);
    expect(unit[1]).toBeCloseTo(0.8, 5);
  });

  it('validates Why this output against PRD 8.6.5 rules and formats fallback templates', () => {
    expect(
      validateWhySentence(
        'You rated several energetic Afrobeats tracks highly this month.',
      ),
    ).toBe('You rated several energetic Afrobeats tracks highly this month.');

    expect(
      validateWhySentence('Too "quoted" to pass.'),
    ).toBeNull();
    expect(
      validateWhySentence('Visit https://example.com to listen.'),
    ).toBeNull();
    expect(
      validateWhySentence('Ping @user for details.'),
    ).toBeNull();
    expect(
      validateWhySentence('First sentence. Second sentence.'),
    ).toBeNull();
    expect(
      validateWhySentence(
        Array.from({ length: WHY_MAX_WORDS + 1 }, () => 'word').join(' '),
      ),
    ).toBeNull();

    const facts = buildWhyFacts({
      song: {
        source: 'ITUNES',
        title: 'Essence',
        artist: 'Wizkid',
        genre: 'Afrobeats',
      },
      songMoods: ['ENERGETIC'],
      topMoods: [{ mood: 'ENERGETIC', percent: 60 }],
      averageRatingInGenre: 4.5,
      matchCount: 4,
      similarLikedSong: null,
    });
    expect(formatWhyFallbackSentence(facts)).toBe(
      'You rated 4 energetic songs in Afrobeats 4.5 stars on average.',
    );

    const emptyFacts = buildWhyFacts({
      song: {
        source: 'OFFLINE_SEED',
        title: 'Horizon',
        artist: 'Artist',
        genre: null,
      },
      songMoods: [],
      topMoods: [],
      averageRatingInGenre: null,
      matchCount: 0,
      similarLikedSong: null,
    });
    expect(formatWhyFallbackSentence(emptyFacts)).toBe(WHY_DEFAULT_FALLBACK);
  });
});
