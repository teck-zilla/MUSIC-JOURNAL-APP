import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { safeTimezone } from './insights';

export const HEARTBEAT_INTERVAL_MS = 60_000;
export const HEARTBEAT_SESSION_GAP_MS = 5 * 60_000;
export const HEARTBEAT_MAX_ACTIVE_SECONDS = 300;
export const RECENT_SIGN_IN_WINDOW_MS = 10 * 60_000;
export const LOGIN_ATTEMPT_RETENTION_DAYS = 90;
export const SYSTEM_EVENT_RETENTION_DAYS = 30;
export const CRON_EMBED_BATCH_LIMIT = 50;
export const CROWD_MOOD_MIN_ENTRIES = 3;
export const TIMEZONE_COOKIE_NAME = 'ms_tz';

export const heartbeatSchema = z
  .object({
    activeSeconds: z.number().int().min(0).max(HEARTBEAT_MAX_ACTIVE_SECONDS),
    closing: z.boolean().optional(),
  })
  .strict();

export function isValidIanaTimezone(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

// FR-43: Export and Delete require a sign in within the last 10 minutes.
export function isRecentSignIn(
  sessionCreatedAt: Date | string,
  now: Date = new Date(),
): boolean {
  const created =
    sessionCreatedAt instanceof Date
      ? sessionCreatedAt
      : new Date(sessionCreatedAt);
  const createdMs = created.getTime();
  if (Number.isNaN(createdMs)) return false;
  const ageMs = now.getTime() - createdMs;
  return ageMs >= -60_000 && ageMs <= RECENT_SIGN_IN_WINDOW_MS;
}

// FR-42: A heartbeat more than 5 minutes after the last one starts a new UsageSession.
export function shouldStartNewUsageSession(
  lastHeartbeatAt: Date,
  now: Date,
): boolean {
  return now.getTime() - lastHeartbeatAt.getTime() > HEARTBEAT_SESSION_GAP_MS;
}

// Security rule: Compare cron secret with constant-time compare (security-and-secrets.md).
export function verifyCronAuthorization(
  authorizationHeader: string | null | undefined,
  expectedSecret: string,
): boolean {
  if (!authorizationHeader || !expectedSecret) return false;
  const prefix = 'Bearer ';
  if (!authorizationHeader.startsWith(prefix)) return false;
  const token = authorizationHeader.slice(prefix.length);
  const providedBuf = Buffer.from(token, 'utf8');
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

// PRD section 4 & FR-38: Complete system data disclosure list for Settings, Privacy.
export const SYSTEM_DATA_DISCLOSURES: ReadonlyArray<string> = [
  'Email and name from your sign-in provider. Your provider profile picture is not stored.',
  'Time zone, taken from your browser at sign-in and editable below.',
  'Device label and last-seen time for each linked device.',
  'Session records, with no raw IP address stored.',
  'A salted one-way hash of your IP address, used only for sign-in lockout.',
  'Active seconds in the app for each visit, used only to run the product (never shown or exported).',
  'Counts of daily actions (entries, searches, "Why this?" questions, and reports) used to enforce daily limits.',
];

export const NOTES_PRIVACY_STATEMENT =
  'Your journal notes never leave the database except to Music Story Community when you turn sharing on for an entry.';

export const AI_PRIVACY_STATEMENT =
  'For "Why this?" explanations on Discover, Music Story sends only public song facts (title, artist, genre, mood labels) and averaged numbers (your top mood percentages, average rating in that genre, and matching entry count) to Cloudflare Workers AI. Your journal notes, custom listening contexts, display name, email, and manual songs are never sent.';

export type ExportedEntry = {
  id: string;
  songTitle: string;
  songArtist: string;
  songAlbum: string | null;
  songSource: string;
  rating: number;
  moods: string[];
  context: string | null;
  note: string | null;
  origin: string;
  listenedAt: string;
  createdAt: string;
  updatedAt: string;
};

export type ExportedPlay = {
  id: string;
  songTitle: string;
  songArtist: string;
  origin: string;
  playedAt: string;
  playedMs: number;
};

export type ExportedConnection = {
  platform: string;
  status: string;
  handle: string | null;
  simulated: boolean;
  connectedAt: string | null;
  disconnectedAt: string | null;
};

export type ExportedDevice = {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
};

export type ExportedGroupShare = {
  id: string;
  entryId: string;
  groupName: string;
  sharedAt: string;
  hiddenAt: string | null;
};

// FR-43 & member-data.md: Export holds ONLY entries, plays, platformConnections, devices (no hashes), and groupShares.
export type MemberDataExport = {
  exportedAt: string;
  entries: ExportedEntry[];
  plays: ExportedPlay[];
  platformConnections: ExportedConnection[];
  devices: ExportedDevice[];
  groupShares: ExportedGroupShare[];
};

export function buildMemberExportPayload(input: {
  entries: ExportedEntry[];
  plays: ExportedPlay[];
  platformConnections: ExportedConnection[];
  devices: ExportedDevice[];
  groupShares: ExportedGroupShare[];
  now?: Date;
}): MemberDataExport {
  return {
    exportedAt: (input.now ?? new Date()).toISOString(),
    entries: input.entries,
    plays: input.plays,
    platformConnections: input.platformConnections,
    devices: input.devices,
    groupShares: input.groupShares,
  };
}

export function resolveInitialTimezoneFromCookie(
  rawCookieValue: string | null | undefined,
): string {
  if (!rawCookieValue) return 'UTC';
  try {
    const decoded = decodeURIComponent(rawCookieValue);
    return safeTimezone(decoded);
  } catch {
    return 'UTC';
  }
}
