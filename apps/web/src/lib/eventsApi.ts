import type {
  PublicEventDetailResponse,
  PublicEventListResponse,
} from '../types/events';
import { apiFetch } from './api';

export interface FetchPublicEventsParams {
  page?: number;
  limit?: number;
  city?: string;
  category?: string;
  q?: string;
}

export function fetchPublicEvents(
  params: FetchPublicEventsParams = {},
  signal?: AbortSignal,
): Promise<PublicEventListResponse> {
  const searchParams = new URLSearchParams();
  if (params.page !== undefined) searchParams.set('page', String(params.page));
  if (params.limit !== undefined) searchParams.set('limit', String(params.limit));
  if (params.city) searchParams.set('city', params.city);
  if (params.category) searchParams.set('category', params.category);
  if (params.q) searchParams.set('q', params.q);

  const query = searchParams.toString();
  const path = query ? `/api/events?${query}` : '/api/events';

  return apiFetch<PublicEventListResponse>(path, { signal });
}

export function fetchPublicEventBySlug(
  slug: string,
  signal?: AbortSignal,
): Promise<PublicEventDetailResponse> {
  return apiFetch<PublicEventDetailResponse>(
    `/api/events/${encodeURIComponent(slug)}`,
    { signal },
  );
}
