export type OrganizerEventStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
export type ShowtimeStatusDto = 'SCHEDULED' | 'ON_SALE' | 'CLOSED';
export type EffectiveSeatStatusDto = 'AVAILABLE' | 'HELD' | 'BOOKED';
export type BookingStatusDto = 'PENDING_HOLD' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
export type PaymentTransactionStatusDto = 'AUTHORIZED' | 'CAPTURED' | 'FAILED';

export interface OrganizerVenueListItemDto {
  id: string;
  organizerId: string;
  name: string;
  city: string;
  address: string;
  seatCount: number;
  eventCount: number;
  createdAt: string;
}

export interface OrganizerVenueSeatDto {
  id: string;
  section: string;
  rowLabel: string;
  seatNumber: string;
  x: number;
  y: number;
  isAccessible: boolean;
}

export interface OrganizerVenueDetailDto {
  id: string;
  organizerId: string;
  name: string;
  city: string;
  address: string;
  layoutMetadata: unknown;
  seatCount: number;
  eventCount: number;
  createdAt: string;
  seats: OrganizerVenueSeatDto[];
}

export interface CreateVenuePayload {
  name: string;
  city: string;
  address: string;
}

export interface AccessibleSeatRef {
  rowLabel: string;
  seatNumber: number;
}

export interface VenueSeatSectionInput {
  name: string;
  rows: string[];
  seatsPerRow: number;
  aisleAfterSeat?: number;
  accessibleSeats: AccessibleSeatRef[];
}

export interface GenerateVenueSeatsPayload {
  sections: VenueSeatSectionInput[];
}

export interface GeneratedSeatSummaryDto {
  venueId: string;
  createdCount: number;
  sections: Array<{
    name: string;
    rowCount: number;
    seatsPerRow: number;
    totalSeats: number;
  }>;
}

export interface OrganizerEventDto {
  id: string;
  organizerId: string;
  venueId: string;
  slug: string;
  title: string;
  category: string;
  description: string;
  status: OrganizerEventStatus;
  createdAt: string;
}

export interface OrganizerEventListItemDto extends OrganizerEventDto {
  showtimeCount: number;
  venue: {
    id: string;
    name: string;
    city: string;
  };
}

export interface CreateDraftEventPayload {
  venueId: string;
  title: string;
  slug?: string;
  category: string;
  description: string;
}

export interface OrganizerShowtimeListItemDto {
  id: string;
  eventId: string;
  startsAt: string;
  holdDurationSeconds: number;
  status: ShowtimeStatusDto;
  createdAt: string;
  seatSummary: {
    totalSeats: number;
    availableSeats: number;
    heldSeats: number;
    bookedSeats: number;
    fillRatePercent: number;
  };
}

export interface CreateShowtimePayload {
  startsAt: string;
  status: 'SCHEDULED' | 'ON_SALE';
  sectionPrices: Array<{
    section: string;
    priceMinor: number;
  }>;
}

export interface OrganizerShowtimeDto {
  id: string;
  eventId: string;
  startsAt: string;
  holdDurationSeconds: number;
  status: ShowtimeStatusDto;
  seatCount: number;
  currencyCode: 'INR';
  createdAt: string;
}

export interface ShowtimeMonitorSeatDto {
  showSeatId: string;
  seatId: string;
  section: string;
  rowLabel: string;
  seatNumber: string;
  x: number;
  y: number;
  isAccessible: boolean;
  priceMinor: number;
  currencyCode: string;
  status: EffectiveSeatStatusDto;
}

export interface ShowtimeMonitorBookingDto {
  id: string;
  status: BookingStatusDto;
  itemCount: number;
  totalMinor: number;
  currencyCode: string;
  latestPaymentStatus: PaymentTransactionStatusDto | null;
  createdAt: string;
  confirmedAt: string | null;
  expiresAt: string | null;
}

export interface ShowtimeMonitorResponseDto {
  showtime: {
    id: string;
    startsAt: string;
    holdDurationSeconds: number;
    status: ShowtimeStatusDto;
    event: {
      id: string;
      slug: string;
      title: string;
      category: string;
      status: OrganizerEventStatus;
      venueName: string;
      venueCity: string;
    };
  };
  summary: {
    totalSeats: number;
    availableSeats: number;
    heldSeats: number;
    bookedSeats: number;
    fillRatePercent: number;
    confirmedBookings: number;
    confirmedRevenueMinor: number;
    currencyCode: 'INR';
  };
  seats: ShowtimeMonitorSeatDto[];
  recentBookings: ShowtimeMonitorBookingDto[];
}

export interface OrganizerEventPerformanceDto {
  eventId: string;
  slug: string;
  title: string;
  status: OrganizerEventStatus;
  venueName: string;
  venueCity: string;
  showtimeCount: number;
  totalSeats: number;
  bookedSeats: number;
  fillRatePercent: number;
  confirmedBookings: number;
  confirmedRevenueMinor: number;
  currencyCode: 'INR';
}

export interface OrganizerDailySeriesPointDto {
  date: string;
  confirmedBookings: number;
  confirmedRevenueMinor: number;
}

export interface OrganizerAnalyticsResponseDto {
  scope: {
    eventId: string | null;
  };
  totals: {
    totalBookings: number;
    confirmedBookings: number;
    pendingHoldBookings: number;
    expiredBookings: number;
    cancelledBookings: number;
    confirmedRevenueMinor: number;
    currencyCode: 'INR';
  };
  conversion: {
    confirmedRatePercent: number;
    expiredRatePercent: number;
    cancelledRatePercent: number;
  };
  paymentTransactions: {
    capturedCount: number;
    authorizedCount: number;
    failedCount: number;
  };
  eventPerformance: OrganizerEventPerformanceDto[];
  dailySeries: OrganizerDailySeriesPointDto[];
}
