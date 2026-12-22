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
