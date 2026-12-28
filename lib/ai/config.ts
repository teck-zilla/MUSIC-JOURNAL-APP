// PRD 8.6.2 & 8.6.4: Model IDs, exact PRD system prompt, and AI limits live in one file.
// Do not change WHY_SYSTEM_PROMPT without owner approval (ai-boundary.md).

export const EMBED_MODEL = '@cf/baai/bge-base-en-v1.5';
export const EMBED_MODEL_VERSION = 'cf-bge-base-en-v1.5:768:v1';
export const EMBED_DIMENSIONS = 768;

export const WHY_MODEL = '@cf/meta/llama-3.2-3b-instruct';
export const WHY_TEMPERATURE = 0.3;
export const WHY_MAX_TOKENS = 60;
export const WHY_TIMEOUT_MS = 5000;
export const EMBED_TIMEOUT_MS = 5000;
export const DAILY_WHY_THIS_LIMIT = 10;
export const WHY_MAX_WORDS = 25;

export const WHY_DEFAULT_FALLBACK = 'This song fits the moods you log most.';

export const WHY_SYSTEM_PROMPT = `You write one short sentence that tells a music app member why a song was suggested to them.
Use only the facts in the FACTS block. Do not add facts. Do not name any person.
Write one sentence of 25 words or fewer. Write in plain English and use 'you'.
Do not use em dashes, emojis, hashtags, links or quotation marks.
If FACTS gives no reason, write: This song fits the moods you log most.
Output the sentence and nothing else.`;
