import { z } from 'zod';

export const showIdParamSchema = z.object({
  showId: z.string().uuid('showId must be a valid UUID.'),
});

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
