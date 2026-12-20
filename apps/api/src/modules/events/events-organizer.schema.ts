import { z } from 'zod';

export const eventIdParamSchema = z.object({
  eventId: z.string().uuid('eventId must be a valid UUID.'),
});

const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const createDraftEventSchema = z.object({
  venueId: z.string().uuid('venueId must be a valid UUID.'),
  title: z.string().trim().min(3, 'Title must be at least 3 characters.').max(140),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, 'Slug must be at least 3 characters.')
    .max(160)
    .regex(slugRegex, 'Slug must contain only lowercase letters, numbers, and hyphens.')
    .optional(),
  category: z.string().trim().min(2, 'Category must be at least 2 characters.').max(80),
  description: z.string().trim().min(10, 'Description must be at least 10 characters.').max(4000),
});

const sectionPriceSchema = z.object({
  section: z.string().trim().min(1, 'Section name is required.').max(60),
  priceMinor: z
    .number()
    .int('priceMinor must be an integer (paise).')
    .min(0, 'priceMinor cannot be negative.'),
});

export const createShowtimeSchema = z.object({
  startsAt: z.string().datetime({ offset: true, message: 'startsAt must be a valid ISO 8601 datetime with timezone.' }),
  status: z.enum(['SCHEDULED', 'ON_SALE']).default('ON_SALE'),
  sectionPrices: z
    .array(sectionPriceSchema)
    .min(1, 'At least one section price is required.')
    .max(20),
});

export type CreateDraftEventInput = z.infer<typeof createDraftEventSchema>;
export type CreateShowtimeInput = z.infer<typeof createShowtimeSchema>;

export interface OrganizerEventDto {
  id: string;
  organizerId: string;
  venueId: string;
  slug: string;
  title: string;
  category: string;
  description: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  createdAt: string;
}

export interface OrganizerShowtimeDto {
  id: string;
  eventId: string;
  startsAt: string;
  holdDurationSeconds: number;
  status: 'SCHEDULED' | 'ON_SALE' | 'CLOSED';
  seatCount: number;
  currencyCode: 'INR';
  createdAt: string;
}
