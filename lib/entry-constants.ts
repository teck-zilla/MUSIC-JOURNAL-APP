export const MOOD_OPTIONS = [
  { value: 'ENERGETIC', label: 'Energetic' },
  { value: 'CHILL', label: 'Chill' },
  { value: 'MELANCHOLIC', label: 'Melancholic' },
  { value: 'FOCUSED', label: 'Focused' },
  { value: 'EUPHORIC', label: 'Euphoric' },
  { value: 'NOSTALGIC', label: 'Nostalgic' },
  { value: 'HYPE', label: 'Hype' },
] as const;

export type MoodValue = (typeof MOOD_OPTIONS)[number]['value'];

export const MOOD_VALUES: readonly [MoodValue, ...MoodValue[]] = [
  'ENERGETIC',
  'CHILL',
  'MELANCHOLIC',
  'FOCUSED',
  'EUPHORIC',
  'NOSTALGIC',
  'HYPE',
];

export const CONTEXT_CHIPS = [
  'Rainy night',
  'Workout',
  'Late night coding',
  'Commute',
  'Road trip',
  'Studying',
] as const;

export type PlayOriginValue = 'SEARCH' | 'DISCOVER' | 'JOURNAL' | 'GROUP';

export const MIN_RATING = 1;
export const MAX_RATING = 5;
export const MIN_MOODS = 1;
export const MAX_MOODS = 3;
export const MAX_CONTEXT_LENGTH = 40;
export const MAX_NOTE_LENGTH = 2000;
export const DAILY_ENTRY_LIMIT = 30;
export const JOURNAL_PAGE_SIZE = 20;
export const LISTENED_AT_MIN_UTC_MS = Date.UTC(2000, 0, 1, 0, 0, 0);
export const LISTENED_AT_MAX_FUTURE_MS = 5 * 60 * 1000;

export type JournalEntrySongSummary = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  artworkUrl: string | null;
  trackViewUrl: string | null;
  source: 'ITUNES' | 'OFFLINE_SEED' | 'MANUAL';
};

export type JournalEntryDto = {
  id: string;
  clientId: string;
  songId: string;
  rating: number;
  moods: MoodValue[];
  context: string | null;
  note: string | null;
  origin: PlayOriginValue;
  listenedAt: string;
  createdAt: string;
  updatedAt: string;
  shared: boolean;
  song: JournalEntrySongSummary;
};

export function moodLabelFor(mood: MoodValue): string {
  const match = MOOD_OPTIONS.find((option) => option.value === mood);
  return match ? match.label : mood;
}

export function isValidListenedAtDate(
  date: Date,
  now: Date = new Date(),
): boolean {
  const time = date.getTime();
  if (Number.isNaN(time)) return false;
  if (time < LISTENED_AT_MIN_UTC_MS) return false;
  if (time > now.getTime() + LISTENED_AT_MAX_FUTURE_MS) return false;
  return true;
}

export function toLocalDateTimeInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

export function parseLocalDateTimeToIso(value: string): string | null {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function formatUtcForTimezone(
  isoUtc: string,
  timeZone: string,
): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return isoUtc;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(date);
  }
}
