import { z } from 'zod';

export const listEventsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'limit must be at least 1')
    .max(50, 'limit must not exceed 50')
    .default(12),
  city: z.string().trim().min(1).max(100).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

export const eventSlugParamSchema = z.object({
  slug: z.string().trim().toLowerCase().min(1, 'Event slug is required.').max(200),
});

export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>;

export interface PublicVenueDto {
  id: string;
  name: string;
  city: string;
  address: string;
}

export interface PublicShowtimeDto {
  id: string;
  startsAt: string;
  status: 'SCHEDULED' | 'ON_SALE';
  holdDurationSeconds: number;
  minPriceMinor: number | null;
  maxPriceMinor: number | null;
  currencyCode: string;
}

export interface PublicEventDto {
  id: string;
  slug: string;
  title: string;
  category: string;
  description: string;
  createdAt: string;
  venue: PublicVenueDto;
  showtimes: PublicShowtimeDto[];
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PublicEventListResponse {
  events: PublicEventDto[];
  pagination: PaginationMeta;
}

export interface PublicEventDetailResponse {
  event: PublicEventDto;
}
