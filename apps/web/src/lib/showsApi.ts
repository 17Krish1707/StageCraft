import type { CreateHoldResponse, PublicShowSeatsResponse } from '../types/shows';
import { apiFetch } from './api';

export function generateHoldIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `hold-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function fetchShowSeatsApi(
  showId: string,
  signal?: AbortSignal,
): Promise<PublicShowSeatsResponse> {
  return apiFetch<PublicShowSeatsResponse>(
    `/api/shows/${encodeURIComponent(showId)}/seats`,
    {
      method: 'GET',
      signal,
    },
  );
}

export async function createSeatHoldApi(params: {
  showId: string;
  seatIds: string[];
  idempotencyKey: string;
}): Promise<CreateHoldResponse> {
  return apiFetch<CreateHoldResponse>(
    `/api/shows/${encodeURIComponent(params.showId)}/holds`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': params.idempotencyKey,
      },
      body: JSON.stringify({
        seatIds: params.seatIds,
      }),
    },
  );
}
