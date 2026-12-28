-- This is an empty migration.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE "JournalEntry" ADD CONSTRAINT entry_rating_range CHECK (rating BETWEEN 1 AND 5);
ALTER TABLE "JournalEntry" ADD CONSTRAINT entry_moods_count CHECK (cardinality(moods) BETWEEN 1 AND 3);

CREATE INDEX IF NOT EXISTS song_title_trgm  ON "Song" USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS song_artist_trgm ON "Song" USING gin (artist gin_trgm_ops);

CREATE INDEX IF NOT EXISTS songvector_moods_gin ON "SongVector" USING gin (moods);
CREATE INDEX IF NOT EXISTS songvector_hnsw ON "SongVector"
  USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);