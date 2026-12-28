import { Prisma, SongSource, SystemEventKind } from '@prisma/client';
import { embedPublicSongs } from './ai/client';
import { EMBED_MODEL_VERSION } from './ai/config';
import { prisma } from './db';
import type { MoodValue } from './entry-constants';
import { seedMoodsForGenre } from './genre-moods';

// PRD 9.4 & 9.5: Write L2-normalised 768-dim vector via parameterized Prisma.sql (never queryRawUnsafe/executeRawUnsafe).
export async function upsertSongVector(
  songId: string,
  moods: ReadonlyArray<MoodValue>,
  genre: string | null,
  normalizedVector: readonly number[],
): Promise<void> {
  const literal = `[${normalizedVector.join(',')}]`;
  const moodArray = [...moods];

  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO "SongVector"
      ("songId", tier, moods, genre, "modelVersion", embedding, "createdAt", "updatedAt")
    VALUES
      (${songId}, 'FREE'::"Tier", ${moodArray}::text[]::"Mood"[], ${genre},
       ${EMBED_MODEL_VERSION}, ${literal}::vector, now(), now())
    ON CONFLICT ("songId") DO UPDATE SET
      moods = EXCLUDED.moods,
      genre = EXCLUDED.genre,
      "modelVersion" = EXCLUDED."modelVersion",
      embedding = EXCLUDED.embedding,
      "updatedAt" = now()
  `);
}

// PRD 8.4 step 2: Embed an ITUNES song asynchronously via Next.js after() if it lacks a vector.
// Never embeds MANUAL songs; writes SystemEvent(EMBED_FAIL) on error without member data (NFR-5).
export async function ensureSongVectorForItunesSong(
  songId: string,
): Promise<void> {
  try {
    const song = await prisma.song.findUnique({
      where: { id: songId },
      select: {
        id: true,
        source: true,
        title: true,
        artist: true,
        album: true,
        genre: true,
        releaseYear: true,
        seedMoods: true,
      },
    });

    if (!song || song.source === SongSource.MANUAL) return;

    const existing = await prisma.$queryRaw<Array<{ hasEmbedding: boolean }>>(
      Prisma.sql`
        SELECT (embedding IS NOT NULL) AS "hasEmbedding"
        FROM "SongVector"
        WHERE "songId" = ${song.id}
        LIMIT 1
      `,
    );
    if (existing[0]?.hasEmbedding) return;

    const vectors = await embedPublicSongs([song]);
    const vector = vectors[0];
    if (!vector) {
      throw new Error('No embedding vector returned');
    }

    const moods =
      song.seedMoods.length > 0
        ? song.seedMoods
        : seedMoodsForGenre(song.genre);

    await upsertSongVector(song.id, moods, song.genre, vector);
  } catch {
    try {
      await prisma.systemEvent.create({
        data: { kind: SystemEventKind.EMBED_FAIL, message: 'SONG_EMBED_FAIL' },
      });
    } catch {
      return;
    }
  }
}
