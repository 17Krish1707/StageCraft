import { prisma } from '../../config/prisma.js';
import { Prisma, type UserRole } from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import type {
  OrganizerVenueDetailDto,
  OrganizerVenueListItemDto,
} from '../organizer/organizer.schema.js';
import type {
  CreateVenueInput,
  GeneratedSeatSummaryDto,
  GenerateVenueSeatsInput,
  OrganizerVenueDto,
} from './venues.schema.js';

interface AuthActor {
  userId: string;
  role: UserRole;
}

function assertVenueOwnership(venueOrganizerId: string, actor: AuthActor): void {
  if (actor.role !== 'ADMIN' && venueOrganizerId !== actor.userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to manage this venue.');
  }
}

export async function createVenue(
  input: CreateVenueInput,
  actor: AuthActor,
): Promise<OrganizerVenueDto> {
  const venue = await prisma.venue.create({
    data: {
      organizerId: actor.userId,
      name: input.name,
      city: input.city,
      address: input.address,
      ...(input.layoutMetadata !== undefined
        ? { layoutMetadata: input.layoutMetadata as Prisma.InputJsonValue }
        : {}),
    },
    select: {
      id: true,
      organizerId: true,
      name: true,
      city: true,
      address: true,
      createdAt: true,
    },
  });

  return {
    id: venue.id,
    organizerId: venue.organizerId,
    name: venue.name,
    city: venue.city,
    address: venue.address,
    createdAt: venue.createdAt.toISOString(),
  };
}

export async function generateVenueSeats(
  venueId: string,
  input: GenerateVenueSeatsInput,
  actor: AuthActor,
): Promise<GeneratedSeatSummaryDto> {
  // Validate layout invariants before opening a DB transaction
  const seenSections = new Set<string>();
  const seatRecordsToCreate: Array<{
    venueId: string;
    section: string;
    rowLabel: string;
    seatNumber: string;
    x: number;
    y: number;
    isAccessible: boolean;
  }> = [];
  const sectionSummaries: GeneratedSeatSummaryDto['sections'] = [];

  const seatGapX = 38;
  const aisleGap = 52;
  const rowGapY = 42;
  const sectionGapY = 48;
  const leftMargin = 108;
  let currentY = 135;

  for (const section of input.sections) {
    const normalizedSectionKey = section.name.toLowerCase();
    if (seenSections.has(normalizedSectionKey)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Duplicate section name "${section.name}" within venue.`,
      );
    }
    seenSections.add(normalizedSectionKey);

    if (section.aisleAfterSeat !== undefined && section.aisleAfterSeat >= section.seatsPerRow) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `aisleAfterSeat must be less than seatsPerRow in section "${section.name}".`,
      );
    }

    const seenRows = new Set<string>();
    for (const rowLabel of section.rows) {
      const normalizedRowKey = rowLabel.toLowerCase();
      if (seenRows.has(normalizedRowKey)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Duplicate row label "${rowLabel}" within section "${section.name}".`,
        );
      }
      seenRows.add(normalizedRowKey);
    }

    // Validate unambiguous accessible seat references scoped to this section
    const accessibleKeys = new Set<string>();
    for (const ref of section.accessibleSeats) {
      if (!seenRows.has(ref.rowLabel.toLowerCase())) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Accessible seat "${ref.rowLabel}-${ref.seatNumber}" references unknown row "${ref.rowLabel}" in section "${section.name}".`,
        );
      }
      if (ref.seatNumber > section.seatsPerRow) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Accessible seat "${ref.rowLabel}-${ref.seatNumber}" exceeds seatsPerRow (${section.seatsPerRow}) in section "${section.name}".`,
        );
      }
      const key = `${ref.rowLabel.toLowerCase()}::${ref.seatNumber}`;
      if (accessibleKeys.has(key)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Duplicate accessible seat reference "${ref.rowLabel}-${ref.seatNumber}" in section "${section.name}".`,
        );
      }
      accessibleKeys.add(key);
    }

    for (const rowLabel of section.rows) {
      for (let s = 1; s <= section.seatsPerRow; s++) {
        const aisleOffset =
          section.aisleAfterSeat !== undefined && s > section.aisleAfterSeat ? aisleGap : 0;
        const x = leftMargin + (s - 1) * seatGapX + aisleOffset;
        const isAccessible = accessibleKeys.has(`${rowLabel.toLowerCase()}::${s}`);

        seatRecordsToCreate.push({
          venueId,
          section: section.name,
          rowLabel,
          seatNumber: String(s),
          x,
          y: currentY,
          isAccessible,
        });
      }
      currentY += rowGapY;
    }

    currentY += sectionGapY;
    sectionSummaries.push({
      name: section.name,
      rowCount: section.rows.length,
      seatsPerRow: section.seatsPerRow,
      totalSeats: section.rows.length * section.seatsPerRow,
    });
  }

  try {
    await prisma.$transaction(async (tx) => {
      const venue = await tx.venue.findUnique({
        where: { id: venueId },
        select: { id: true, organizerId: true },
      });

      if (!venue) {
        throw new AppError(404, 'VENUE_NOT_FOUND', 'Venue not found.');
      }

      assertVenueOwnership(venue.organizerId, actor);

      const existingSeatCount = await tx.seat.count({
        where: { venueId },
      });

      if (existingSeatCount > 0) {
        throw new AppError(
          409,
          'SEATS_ALREADY_EXIST',
          'Seat layout has already been generated for this venue.',
        );
      }

      await tx.seat.createMany({
        data: seatRecordsToCreate,
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError(
        409,
        'SEATS_ALREADY_EXIST',
        'Duplicate seat coordinates or seat labels detected for this venue.',
      );
    }
    throw error;
  }

  return {
    venueId,
    createdCount: seatRecordsToCreate.length,
    sections: sectionSummaries,
  };
}

export async function listOrganizerVenues(
  actor: AuthActor,
): Promise<OrganizerVenueListItemDto[]> {
  const rows = await prisma.venue.findMany({
    where: actor.role === 'ADMIN' ? {} : { organizerId: actor.userId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      organizerId: true,
      name: true,
      city: true,
      address: true,
      createdAt: true,
      _count: {
        select: {
          seats: true,
          events: true,
        },
      },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    organizerId: row.organizerId,
    name: row.name,
    city: row.city,
    address: row.address,
    seatCount: row._count.seats,
    eventCount: row._count.events,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function getOrganizerVenueById(
  venueId: string,
  actor: AuthActor,
): Promise<OrganizerVenueDetailDto> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      id: true,
      organizerId: true,
      name: true,
      city: true,
      address: true,
      layoutMetadata: true,
      createdAt: true,
      _count: {
        select: {
          seats: true,
          events: true,
        },
      },
      seats: {
        orderBy: [
          { y: 'asc' },
          { x: 'asc' },
          { section: 'asc' },
          { rowLabel: 'asc' },
          { seatNumber: 'asc' },
        ],
        select: {
          id: true,
          section: true,
          rowLabel: true,
          seatNumber: true,
          x: true,
          y: true,
          isAccessible: true,
        },
      },
    },
  });

  if (!venue) {
    throw new AppError(404, 'VENUE_NOT_FOUND', 'Venue not found.');
  }

  assertVenueOwnership(venue.organizerId, actor);

  return {
    id: venue.id,
    organizerId: venue.organizerId,
    name: venue.name,
    city: venue.city,
    address: venue.address,
    layoutMetadata: venue.layoutMetadata,
    seatCount: venue._count.seats,
    eventCount: venue._count.events,
    createdAt: venue.createdAt.toISOString(),
    seats: venue.seats,
  };
}
