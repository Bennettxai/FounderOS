import { useQuery } from '@tanstack/react-query';
import { useSession } from '@/lib/session';
import { membersQuery } from './api';

/** §5.1: owner > admin > manager > member. The server enforces it; the UI only explains. */
export type Role = 'owner' | 'admin' | 'manager' | 'member';
const RANK: Record<Role, number> = { owner: 4, admin: 3, manager: 2, member: 1 };

export function atLeast(r: Role | null | undefined, min: Role): boolean {
  return !!r && RANK[r] >= RANK[min];
}

export function reasonFor(min: Role): string {
  return min === 'admin' ? 'Admins and owners do this' : min === 'manager' ? 'Managers and up do this' : '';
}

/** The viewer's role here, from the members list (null while unknown). */
export function useRole(): { role: Role | null; userId: string | null } {
  const session = useSession();
  const members = useQuery(membersQuery);
  const userId = session.data?.user.id ?? null;
  const r = members.data?.find((m) => m.user_id === userId)?.role;
  const role = r === 'owner' || r === 'admin' || r === 'manager' || r === 'member' ? r : null;
  return { role, userId };
}
