export type AuthSyncEvent =
  | { type: 'AUTH_CHANGED' }
  | { type: 'LOGOUT' };

export const AUTH_SYNC_CHANNEL_NAME = 'stagecraft-auth';

/**
 * Broadcasts a non-sensitive authentication state signal to other tabs.
 * Never transmits access tokens, refresh tokens, cookies, or user PII.
 */
export function notifyAuthEvent(type: AuthSyncEvent['type']): void {
  if (typeof BroadcastChannel === 'undefined') {
    return;
  }

  const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL_NAME);
  try {
    const payload: AuthSyncEvent = { type };
    channel.postMessage(payload);
  } finally {
    channel.close();
  }
}

/**
 * Subscribes to authentication state signals from other browser tabs.
 * Returns a cleanup function that removes the listener and closes the channel.
 */
export function subscribeAuthEvents(
  handler: (event: AuthSyncEvent) => void,
): () => void {
  if (typeof BroadcastChannel === 'undefined') {
    return () => {};
  }

  const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL_NAME);
  const onMessage = (message: MessageEvent<unknown>) => {
    const data = message.data;
    if (!data || typeof data !== 'object') {
      return;
    }
    const type = (data as { type?: unknown }).type;
    if (type === 'AUTH_CHANGED' || type === 'LOGOUT') {
      handler({ type });
    }
  };

  channel.addEventListener('message', onMessage);

  return () => {
    channel.removeEventListener('message', onMessage);
    channel.close();
  };
}
