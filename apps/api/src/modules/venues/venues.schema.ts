import { z } from 'zod';

export const venueIdParamSchema = z.object({
  venueId: z.string().uuid('venueId must be a valid UUID.'),
});

export const createVenueSchema = z.object({
  name: z.string().trim().min(2, 'Venue name must be at least 2 characters.').max(120),
  city: z.string().trim().min(2, 'City must be at least 2 characters.').max(80),
  address: z.string().trim().min(5, 'Address must be at least 5 characters.').max(250),
  layoutMetadata: z.record(z.unknown()).optional(),
});

const accessibleSeatRefSchema = z.object({
  rowLabel: z.string().trim().min(1).max(16),
  seatNumber: z.coerce.number().int().min(1).max(100),
});

const seatSectionInputSchema = z.object({
  name: z.string().trim().min(1, 'Section name is required.').max(60),
  rows: z
    .array(z.string().trim().min(1, 'Row label cannot be empty.').max(16))
    .min(1, 'Each section must have at least 1 row.')
    .max(50),
  seatsPerRow: z.number().int().min(1, 'seatsPerRow must be at least 1.').max(100),
  aisleAfterSeat: z.number().int().min(1).max(99).optional(),
  accessibleSeats: z.array(accessibleSeatRefSchema).default([]),
});

export const generateVenueSeatsSchema = z.object({
  sections: z
    .array(seatSectionInputSchema)
    .min(1, 'At least one section is required.')
    .max(20),
});

export type CreateVenueInput = z.infer<typeof createVenueSchema>;
export type GenerateVenueSeatsInput = z.infer<typeof generateVenueSeatsSchema>;

export interface OrganizerVenueDto {
  id: string;
  organizerId: string;
  name: string;
  city: string;
  address: string;
  createdAt: string;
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
