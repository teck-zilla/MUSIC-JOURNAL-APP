import { normalizeDisplayName } from './auth-helpers';

export type AuthenticatedMember = {
  userId: string;
  displayName: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function extractAuthenticatedMember(session: unknown): AuthenticatedMember | null {
  if (!isRecord(session) || !isRecord(session.user)) return null;
  const { id, displayName, name } = session.user;
  if (typeof id !== 'string' || id.trim().length === 0) return null;

  const preferredName =
    typeof displayName === 'string' && displayName.trim().length > 0 ? displayName : name;

  return {
    userId: id,
    displayName: normalizeDisplayName(preferredName),
  };
}
