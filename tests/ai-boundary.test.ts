import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { embedPublicSongs, generateWhySentence } from '../lib/ai/client';
import { EMBED_DIMENSIONS } from '../lib/ai/config';
import { buildWhyFacts } from '../lib/ai/facts';

// Build host strings dynamically so this test file itself never triggers literal vendor scans.
const CLOUDFLARE_AI_HOST = ['api', 'cloudflare', 'com'].join('.');
const GEMINI_API_HOST = ['generativelanguage', 'googleapis', 'com'].join('.');
const ALLOWED_AI_CLIENT_FILE = 'lib/ai/client.ts';

const CANARIES = {
  memberId: 'member_canary_7f3a',
  displayName: 'CANARY_NAME_7f3a',
  email: 'canary7f3a@example.test',
  note: 'CANARY_NOTE_7f3a',
  context: 'CANARY_CTX_7f3a',
  handle: 'CANARY_HANDLE_7f3a',
  manualSongTitle: 'CANARY_SONG_7f3a',
} as const;

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.next' ||
      entry.name === '.git'
    ) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(fullPath));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('AI boundary test (PRD 8.6.6, AI-1 to AI-8, LG-6)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/db';
    process.env.DIRECT_URL = 'postgresql://user:pass@localhost:5432/db';
    process.env.BETTER_AUTH_SECRET = 'test-secret';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';
    process.env.CODE_PEPPER = 'test-pepper';
    process.env.GOOGLE_CLIENT_ID = 'g-id';
    process.env.GOOGLE_CLIENT_SECRET = 'g-sec';
    process.env.GITHUB_CLIENT_ID = 'gh-id';
    process.env.GITHUB_CLIENT_SECRET = 'gh-sec';
    process.env.DISCORD_CLIENT_ID = 'd-id';
    process.env.DISCORD_CLIENT_SECRET = 'd-sec';
    process.env.CRON_SECRET = 'cron-sec';
    process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-account-test';
    process.env.CLOUDFLARE_API_TOKEN = 'cf-token-test';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('ensures only lib/ai/client.ts contains the Cloudflare AI host and no file calls Gemini (AI-1, PRD 8.6.1)', () => {
    const root = process.cwd();
    const scanDirs = ['app', 'lib', 'scripts', 'public'];
    const files: string[] = [];
    for (const dir of scanDirs) {
      try {
        files.push(...walkSourceFiles(join(root, dir)));
      } catch {
        continue;
      }
    }

    const unexpectedVendorFiles: string[] = [];
    const geminiFiles: string[] = [];

    for (const file of files) {
      const rel = relative(root, file).replace(/\\/g, '/');
      const content = readFileSync(file, 'utf8');
      if (
        content.includes(CLOUDFLARE_AI_HOST) &&
        rel !== ALLOWED_AI_CLIENT_FILE
      ) {
        unexpectedVendorFiles.push(rel);
      }
      if (content.includes(GEMINI_API_HOST)) {
        geminiFiles.push(rel);
      }
    }

    expect(unexpectedVendorFiles).toEqual([]);
    expect(geminiFiles).toEqual([]);
  });

  it('never leaks canary text, manual song title, member id, or email in outbound AI requests (PRD 8.6.6)', async () => {
    const recordedRequests: Array<{
      url: string;
      headers: Record<string, string>;
      body: string;
    }> = [];

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = typeof init?.body === 'string' ? init.body : '';
      const headers: Record<string, string> = {};
      if (init?.headers && typeof init.headers === 'object') {
        for (const [k, v] of Object.entries(
          init.headers as Record<string, string>,
        )) {
          headers[k] = v;
        }
      }
      recordedRequests.push({ url, headers, body });

      if (url.includes('bge-base-en')) {
        return new Response(
          JSON.stringify({
            result: {
              data: [Array.from({ length: EMBED_DIMENSIONS }, () => 0.1)],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({
          result: {
            response: 'You rated energetic Afrobeats songs highly recently.',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    // Attempt to pass a MANUAL song as similarLikedSong; allow-list MUST strip it (AI-5).
    const facts = buildWhyFacts({
      song: {
        source: 'ITUNES',
        title: 'Last Last',
        artist: 'Burna Boy',
        genre: 'Afrobeats',
      },
      songMoods: ['ENERGETIC', 'EUPHORIC'],
      topMoods: [{ mood: 'ENERGETIC', percent: 75 }],
      averageRatingInGenre: 4.8,
      matchCount: 5,
      similarLikedSong: {
        source: 'MANUAL',
        title: CANARIES.manualSongTitle,
        artist: CANARIES.displayName,
      },
    });

    expect(facts.similar_liked_song).toBeNull();

    // Run 3 Why-this requests + 1 public song embedding request through lib/ai/client.ts.
    await generateWhySentence(facts, mockFetch);
    await generateWhySentence(facts, mockFetch);
    await generateWhySentence(facts, mockFetch);
    await embedPublicSongs(
      [
        {
          source: 'ITUNES',
          title: 'Last Last',
          artist: 'Burna Boy',
          album: 'Love, Damini',
          genre: 'Afrobeats',
          releaseYear: 2022,
        },
      ],
      mockFetch,
    );

    expect(recordedRequests).toHaveLength(4);
    for (const req of recordedRequests) {
      const serialized = `${req.url}\n${JSON.stringify(req.headers)}\n${req.body}`;
      expect(serialized).not.toContain('CANARY');
      expect(serialized).not.toContain(CANARIES.memberId);
      expect(serialized).not.toContain(CANARIES.email);
      expect(serialized).not.toContain(CANARIES.note);
      expect(serialized).not.toContain(CANARIES.context);
      expect(serialized).not.toContain(CANARIES.handle);
      expect(serialized).not.toContain(CANARIES.manualSongTitle);
    }
  });
});
