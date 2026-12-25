import { apiFetch } from '../../lib/api';
import type { CustomerBookingListResponse } from '../../types/bookings';

export const DEFAULT_BOOKINGS_PAGE_SIZE = 12;

export interface FetchMyBookingsParams {
  page?: number;
  limit?: number;
  signal?: AbortSignal;
}

export async function fetchMyBookingsApi(
  params: FetchMyBookingsParams = {},
): Promise<CustomerBookingListResponse> {
  const page = params.page ?? 1;
  const limit = params.limit ?? DEFAULT_BOOKINGS_PAGE_SIZE;

  const query = new URLSearchParams({
    page: String(page),
    limit: String(limit),
  });

  return apiFetch<CustomerBookingListResponse>(`/api/bookings/me?${query.toString()}`, {
    method: 'GET',
    signal: params.signal,
  });
}
