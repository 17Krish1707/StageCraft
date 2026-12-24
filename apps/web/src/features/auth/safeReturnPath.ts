/**
 * Accepts only same-origin relative paths (prevents open-redirect attacks via router state).
 */
export function getSafeReturnPath(state: unknown): string {
  if (!state || typeof state !== 'object') return '/';
  const from = (state as { from?: unknown }).from;
  if (typeof from !== 'string') return '/';
  if (!from.startsWith('/') || from.startsWith('//')) return '/';
  if (from === '/login' || from === '/register') return '/';
  return from;
}
