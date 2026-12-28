export const MVP_PLATFORM_OPTIONS = [
  { id: 'SPOTIFY', slug: 'spotify', label: 'Spotify' },
  { id: 'APPLE_MUSIC', slug: 'apple_music', label: 'Apple Music' },
  { id: 'YT_MUSIC', slug: 'yt_music', label: 'YT Music' },
  { id: 'TIDAL', slug: 'tidal', label: 'Tidal' },
] as const;

export type MvpPlatform = (typeof MVP_PLATFORM_OPTIONS)[number]['id'];

export const MVP_PLATFORM_VALUES: readonly [MvpPlatform, ...MvpPlatform[]] = [
  'SPOTIFY',
  'APPLE_MUSIC',
  'YT_MUSIC',
  'TIDAL',
];

export type ConnectionStatusValue = 'NOT_CONNECTED' | 'CONNECTED' | 'ERROR';

export const DEMO_CONNECTION_NOTICE =
  'Demo connection. Nothing is shared with the platform.';
export const CONNECTION_TIMEOUT_MS = 60_000;
export const MAX_HANDLE_LENGTH = 60;
export const MAX_DISPLAY_NAME_LENGTH = 40;

export type PlatformConnectionDto = {
  platform: MvpPlatform;
  status: ConnectionStatusValue;
  handle: string | null;
  simulated: boolean;
  connectedAt: string | null;
  disconnectedAt: string | null;
  updatedAt: string;
};

export function platformLabelFor(platform: MvpPlatform): string {
  const match = MVP_PLATFORM_OPTIONS.find((item) => item.id === platform);
  return match ? match.label : platform;
}

export function platformSlugFor(platform: MvpPlatform): string {
  const match = MVP_PLATFORM_OPTIONS.find((item) => item.id === platform);
  return match ? match.slug : platform.toLowerCase();
}
