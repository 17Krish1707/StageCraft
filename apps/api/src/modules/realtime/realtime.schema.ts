import { z } from 'zod';

export const showRoomPayloadSchema = z
  .object({
    showtimeId: z.string().uuid('showtimeId must be a valid UUID.'),
  })
  .strict();

export type ShowRoomPayload = z.infer<typeof showRoomPayloadSchema>;

export interface RoomAckSuccess {
  ok: true;
  room: string;
}

export interface RoomAckError {
  ok: false;
  error: 'VALIDATION_ERROR' | 'SHOWTIME_NOT_FOUND' | 'INTERNAL_ERROR';
  message: string;
}

export type RoomAck = RoomAckSuccess | RoomAckError;

export const SEATS_UPDATED_EVENT = 'seats:updated';

export interface SeatsUpdatedPayload {
  showtimeId: string;
}

export function getShowRoomName(showtimeId: string): string {
  return `show:${showtimeId}`;
}
