export type EffectiveSeatStatus = 'AVAILABLE' | 'HELD' | 'BOOKED';

export interface PublicShowSeatDto {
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
  status: EffectiveSeatStatus;
}

export interface PublicShowSeatsResponse {
  showtimeId: string;
  seats: PublicShowSeatDto[];
}

export interface HoldItemDto {
  showSeatId: string;
  seatId: string;
  priceMinor: number;
  currencyCode: string;
}

export interface HoldBookingDto {
  id: string;
  showtimeId: string;
  status: 'PENDING_HOLD';
  totalMinor: number;
  currencyCode: string;
  expiresAt: string;
  createdAt: string;
  items: HoldItemDto[];
}

export interface CreateHoldResponse {
  booking: HoldBookingDto;
}
