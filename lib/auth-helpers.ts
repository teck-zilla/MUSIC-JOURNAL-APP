import { createHmac } from 'node:crypto';

export const DEVICE_COOKIE_NAME = 'ms_device';
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

const SIGN_IN_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Sign in was cancelled. You can try again whenever you are ready.',
  state_mismatch: 'Sign in session expired. Please try again.',
  state_not_found: 'Sign in session expired. Please try again.',
  invalid_code: 'Sign in could not be verified. Please try again.',
  unable_to_create_user: 'We could not finish creating your account. Please try again.',
  unable_to_create_session: 'We could not start your session. Please try again.',
  email_not_found: 'Your sign in provider did not share an email address.',
  provider_not_found: 'That sign in provider is not available right now.',
};

export function mapSignInError(code: string | null | undefined): string | null {
  if (!code) return null;
  const normalized = code.trim().toLowerCase();
  if (!normalized) return null;
  return SIGN_IN_ERROR_MESSAGES[normalized] ?? 'Sign in could not finish. Please try again.';
}

export function normalizeDisplayName(rawName: unknown): string {
  if (typeof rawName !== 'string') return 'Member';
  const trimmed = rawName.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 40) : 'Member';
}

export function hashIpAddress(ip: string | null | undefined, pepper: string): string | null {
  const trimmed = ip?.trim();
  if (!trimmed) return null;
  return createHmac('sha256', pepper).update(trimmed).digest('hex');
}

export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [rawKey, ...rest] = part.trim().split('=');
    if (rawKey === name) {
      const rawValue = rest.join('=');
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }
  return undefined;
}

export function buildTrustedOrigins(betterAuthUrl: string, nodeEnv: string | undefined): string[] {
  const parsed = new URL(betterAuthUrl);
  const origins = new Set<string>([parsed.origin]);

  // Allow loopback aliases in local development only so localhost and 127.0.0.1 do not 403.
  if (nodeEnv !== 'production') {
    const portSuffix = parsed.port ? `:${parsed.port}` : '';
    if (parsed.hostname === 'localhost') {
      origins.add(`${parsed.protocol}//127.0.0.1${portSuffix}`);
    } else if (parsed.hostname === '127.0.0.1') {
      origins.add(`${parsed.protocol}//localhost${portSuffix}`);
    }
  }

  return Array.from(origins);
}
