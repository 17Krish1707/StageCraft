import type { BookingStatus } from './payments';

export interface CustomerBookingListItemDto {
  id: string;
  status: BookingStatus;
  totalMinor: number;
  currencyCode: string;
  expiresAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
  itemCount: number;
  event: {
    slug: string;
    title: string;
    venueName: string;
    venueCity: string;
  };
  showtime: {
    id: string;
    startsAt: string;
  };
}

export interface CustomerBookingListPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface CustomerBookingListResponse {
  bookings: CustomerBookingListItemDto[];
  pagination: CustomerBookingListPagination;
}
