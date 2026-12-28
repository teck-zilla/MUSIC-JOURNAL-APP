import { getEnv } from '../env';
import {
  EMBED_DIMENSIONS,
  EMBED_MODEL,
  EMBED_TIMEOUT_MS,
  WHY_MAX_TOKENS,
  WHY_MODEL,
  WHY_SYSTEM_PROMPT,
  WHY_TEMPERATURE,
  WHY_TIMEOUT_MS,
} from './config';
import {
  buildEmbeddingText,
  formatWhyFactsUserMessage,
  type PublicSongForEmbedding,
  type WhyFacts,
} from './facts';

// AI-1: This is the ONLY file allowed to contain the Cloudflare Workers AI vendor URL or call the vendor.
const WORKERS_AI_BASE_URL = 'https://api.cloudflare.com/client/v4/accounts';

export function l2Normalize(vector: readonly number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0)) || 1;
  return vector.map((x) => x / norm);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseEmbeddingVectors(payload: unknown): number[][] {
  if (!isRecord(payload) || !isRecord(payload.result)) {
    throw new Error('Invalid Workers AI embedding response');
  }
  const data = payload.result.data;
  if (!Array.isArray(data)) {
    throw new Error('Missing embedding vectors in Workers AI response');
  }

  return data.map((row) => {
    if (
      !Array.isArray(row) ||
      row.length !== EMBED_DIMENSIONS ||
      !row.every((item) => typeof item === 'number' && Number.isFinite(item))
    ) {
      throw new Error('Unexpected embedding vector shape');
    }
    return l2Normalize(row);
  });
}

function parseWhyResponseText(payload: unknown): string {
  if (!isRecord(payload) || !isRecord(payload.result)) {
    throw new Error('Invalid Workers AI chat response');
  }
  const response = payload.result.response;
  if (typeof response !== 'string') {
    throw new Error('Missing text in Workers AI chat response');
  }
  return response;
}

// AI-2: Accepts only PublicSongForEmbedding and builds text through buildEmbeddingText (rejects MANUAL).
export async function embedPublicSongs(
  songs: ReadonlyArray<PublicSongForEmbedding>,
  fetchImpl: typeof fetch = fetch,
): Promise<number[][]> {
  if (songs.length === 0) return [];
  const texts = songs.map(buildEmbeddingText);
  const env = getEnv();

  const response = await fetchImpl(
    `${WORKERS_AI_BASE_URL}/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${EMBED_MODEL}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: texts }),
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
    },
  );

  if (!response.ok) {
    throw new Error(`embed_failed:${response.status}`);
  }

  const payload: unknown = await response.json();
  return parseEmbeddingVectors(payload);
}

// AI-4: Accepts ONLY WhyFacts (built by buildWhyFacts), never raw strings or arbitrary objects.
// PRD 8.6.5 (A56): 5-second timeout, never retries.
export async function generateWhySentence(
  facts: WhyFacts,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const env = getEnv();
  const userMessage = formatWhyFactsUserMessage(facts);

  const response = await fetchImpl(
    `${WORKERS_AI_BASE_URL}/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${WHY_MODEL}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: WHY_SYSTEM_PROMPT },
          { role: 'user', content: userMessage },
        ],
        temperature: WHY_TEMPERATURE,
        max_tokens: WHY_MAX_TOKENS,
      }),
      signal: AbortSignal.timeout(WHY_TIMEOUT_MS),
    },
  );

  if (!response.ok) {
    throw new Error(`why_failed:${response.status}`);
  }

  const payload: unknown = await response.json();
  return parseWhyResponseText(payload);
}
