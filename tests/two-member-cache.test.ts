import { describe, expect, it } from 'vitest';

import {
  discoverTagForMember,
  INSIGHTS_RANGES,
  insightsTagsForMember,
} from '../lib/cache-tags';
import { discoverCacheKey } from '../lib/discover';
import { MOOD_VALUES } from '../lib/entry-constants';
import { insightsCacheKey } from '../lib/insights';
import { memberCacheKey } from '../lib/offline-store';

describe('two-member cache key isolation (FR-30, FR-40)', () => {
  const memberA = 'member-alpha-001';
  const memberB = 'member-beta-002';

  it('never generates the same Discover Data Cache key for two members for any mood filter', () => {
    expect(discoverCacheKey(memberA, null)).not.toBe(
      discoverCacheKey(memberB, null),
    );
    for (const mood of MOOD_VALUES) {
      expect(discoverCacheKey(memberA, mood)).not.toBe(
        discoverCacheKey(memberB, mood),
      );
    }
  });

  it('never generates the same Insights Data Cache key for two members for any range', () => {
    for (const range of INSIGHTS_RANGES) {
      expect(insightsCacheKey(memberA, range)).not.toBe(
        insightsCacheKey(memberB, range),
      );
    }
  });

  it('never generates overlapping Discover or Insights cache invalidation tags for two members', () => {
    expect(discoverTagForMember(memberA)).not.toBe(
      discoverTagForMember(memberB),
    );
    const aTags = new Set(insightsTagsForMember(memberA));
    for (const bTag of insightsTagsForMember(memberB)) {
      expect(aTags.has(bTag)).toBe(false);
    }
  });

  it('never generates overlapping client IndexedDB member_cache keys for two members', () => {
    expect(memberCacheKey('entries', memberA)).not.toBe(
      memberCacheKey('entries', memberB),
    );
    for (const mood of [...MOOD_VALUES, 'ALL']) {
      expect(memberCacheKey('discover', memberA, mood)).not.toBe(
        memberCacheKey('discover', memberB, mood),
      );
    }
    for (const range of ['7d', '30d', '90d', 'all']) {
      expect(memberCacheKey('insights', memberA, range)).not.toBe(
        memberCacheKey('insights', memberB, range),
      );
    }
  });
});
