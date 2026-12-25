import { apiFetch } from '../../lib/api';
import type {
  CreateDraftEventPayload,
  CreateShowtimePayload,
  CreateVenuePayload,
  GenerateVenueSeatsPayload,
  GeneratedSeatSummaryDto,
  OrganizerAnalyticsResponseDto,
  OrganizerEventDto,
  OrganizerEventListItemDto,
  OrganizerEventStatus,
  OrganizerShowtimeDto,
  OrganizerShowtimeListItemDto,
  OrganizerVenueDetailDto,
  OrganizerVenueListItemDto,
  ShowtimeMonitorResponseDto,
} from '../../types/organizer';

export async function fetchOrganizerVenuesApi(
  signal?: AbortSignal,
): Promise<{ venues: OrganizerVenueListItemDto[] }> {
  return apiFetch<{ venues: OrganizerVenueListItemDto[] }>('/api/organizer/venues', {
    method: 'GET',
    signal,
  });
}

export async function fetchOrganizerVenueDetailApi(
  venueId: string,
  signal?: AbortSignal,
): Promise<{ venue: OrganizerVenueDetailDto }> {
  return apiFetch<{ venue: OrganizerVenueDetailDto }>(
    `/api/organizer/venues/${encodeURIComponent(venueId)}`,
    {
      method: 'GET',
      signal,
    },
  );
}

export async function createOrganizerVenueApi(
  payload: CreateVenuePayload,
): Promise<{ venue: { id: string; organizerId: string; name: string; city: string; address: string; createdAt: string } }> {
  return apiFetch('/api/organizer/venues', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function generateVenueSeatsApi(
  venueId: string,
  payload: GenerateVenueSeatsPayload,
): Promise<GeneratedSeatSummaryDto> {
  return apiFetch<GeneratedSeatSummaryDto>(
    `/api/organizer/venues/${encodeURIComponent(venueId)}/seats`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchOrganizerEventsApi(
  status?: OrganizerEventStatus,
  signal?: AbortSignal,
): Promise<{ events: OrganizerEventListItemDto[] }> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiFetch<{ events: OrganizerEventListItemDto[] }>(
    `/api/organizer/events${query}`,
    {
      method: 'GET',
      signal,
    },
  );
}

export async function createOrganizerEventApi(
  payload: CreateDraftEventPayload,
): Promise<{ event: OrganizerEventDto }> {
  return apiFetch<{ event: OrganizerEventDto }>('/api/organizer/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchEventShowtimesApi(
  eventId: string,
  signal?: AbortSignal,
): Promise<{ showtimes: OrganizerShowtimeListItemDto[] }> {
  return apiFetch<{ showtimes: OrganizerShowtimeListItemDto[] }>(
    `/api/organizer/events/${encodeURIComponent(eventId)}/showtimes`,
    {
      method: 'GET',
      signal,
    },
  );
}

export async function createEventShowtimeApi(
  eventId: string,
  payload: CreateShowtimePayload,
): Promise<{ showtime: OrganizerShowtimeDto }> {
  return apiFetch<{ showtime: OrganizerShowtimeDto }>(
    `/api/organizer/events/${encodeURIComponent(eventId)}/showtimes`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export async function publishOrganizerEventApi(
  eventId: string,
): Promise<{ event: OrganizerEventDto }> {
  return apiFetch<{ event: OrganizerEventDto }>(
    `/api/organizer/events/${encodeURIComponent(eventId)}/publish`,
    {
      method: 'PATCH',
    },
  );
}

export async function fetchShowtimeMonitorApi(
  showId: string,
  signal?: AbortSignal,
): Promise<ShowtimeMonitorResponseDto> {
  return apiFetch<ShowtimeMonitorResponseDto>(
    `/api/organizer/shows/${encodeURIComponent(showId)}/monitor`,
    {
      method: 'GET',
      signal,
    },
  );
}

export async function fetchOrganizerAnalyticsApi(
  eventId?: string,
  signal?: AbortSignal,
): Promise<OrganizerAnalyticsResponseDto> {
  const query = eventId ? `?eventId=${encodeURIComponent(eventId)}` : '';
  return apiFetch<OrganizerAnalyticsResponseDto>(`/api/organizer/analytics${query}`, {
    method: 'GET',
    signal,
  });
}
