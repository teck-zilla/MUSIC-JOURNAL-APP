import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAuth } from '@/lib/auth';
import {
  extractAuthenticatedMember,
  type AuthenticatedMember,
} from '@/lib/session-helpers';

export type { AuthenticatedMember };

// Every protected server component verifies the session on the server because middleware checks cookie presence only (PRD 7.2).
export async function requireServerSession(): Promise<AuthenticatedMember> {
  const session = await getAuth().api.getSession({
    headers: await headers(),
  });
  const member = extractAuthenticatedMember(session);
  if (!member) {
    redirect('/signin');
  }
  return member;
}
