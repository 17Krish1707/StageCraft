import { prisma } from '../../config/prisma.js';
import { Prisma, type EventStatus, type UserRole } from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import type {
  OrganizerEventListItemDto,
  OrganizerShowtimeListItemDto,
} from '../organizer/organizer.schema.js';
import type {
  CreateDraftEventInput,
  CreateShowtimeInput,
  OrganizerEventDto,
  OrganizerShowtimeDto,
} from './events-organizer.schema.js';

const FIXED_HOLD_DURATION_SECONDS = 300;

interface AuthActor {
  userId: string;
  role: UserRole;
}

function assertOwnership(resourceOrganizerId: string, actor: AuthActor, resourceLabel: string): void {
  if (actor.role !== 'ADMIN' && resourceOrganizerId !== actor.userId) {
    throw new AppError(403, 'FORBIDDEN', `You do not have permission to manage this ${resourceLabel}.`);
  }
}

function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return base || 'event';
}

function mapEventDto(event: {
  id: string;
  organizerId: string;
  venueId: string;
  slug: string;
  title: string;
  category: string;
  description: string;
  status: EventStatus;
  createdAt: Date;
}): OrganizerEventDto {
  return {
    id: event.id,
    organizerId: event.organizerId,
    venueId: event.venueId,
    slug: event.slug,
    title: event.title,
    category: event.category,
    description: event.description,
    status: event.status,
    createdAt: event.createdAt.toISOString(),
  };
}

export async function createDraftEvent(
  input: CreateDraftEventInput,
  actor: AuthActor,
): Promise<OrganizerEventDto> {
  const venue = await prisma.venue.findUnique({
    where: { id: input.venueId },
    select: { id: true, organizerId: true },
  });

  if (!venue) {
    throw new AppError(404, 'VENUE_NOT_FOUND', 'Venue not found.');
  }

  assertOwnership(venue.organizerId, actor, 'venue');

  const resolvedSlug = input.slug ?? slugifyTitle(input.title);

  try {
    const created = await prisma.event.create({
      data: {
        organizerId: actor.userId,
        venueId: input.venueId,
        slug: resolvedSlug,
        title: input.title,
        category: input.category,
        description: input.description,
        status: 'DRAFT',
      },
      select: {
        id: true,
        organizerId: true,
        venueId: true,
        slug: true,
        title: true,
        category: true,
        description: true,
        status: true,
        createdAt: true,
      },
    });

    return mapEventDto(created);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError(409, 'EVENT_SLUG_TAKEN', `An event with slug "${resolvedSlug}" already exists.`);
    }
    throw error;
  }
}

export async function createShowtimeWithInventory(
  eventId: string,
  input: CreateShowtimeInput,
  actor: AuthActor,
): Promise<OrganizerShowtimeDto> {
  const startsAtDate = new Date(input.startsAt);
  if (Number.isNaN(startsAtDate.getTime()) || startsAtDate.getTime() <= Date.now()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Showtime startsAt must be strictly in the future.');
  }

  const priceMap = new Map<string, number>();
  for (const item of input.sectionPrices) {
    const key = item.section.toLowerCase();
    if (priceMap.has(key)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Duplicate section price entry for "${item.section}".`,
      );
    }
    priceMap.set(key, item.priceMinor);
  }

  const result = await prisma.$transaction(async (tx) => {
    const nowRows = await tx.$queryRaw<Array<{ db_now: Date }>>`SELECT NOW() AS db_now`;
    const dbNow = nowRows[0]?.db_now ?? new Date();
    if (startsAtDate.getTime() <= dbNow.getTime()) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Showtime startsAt must be strictly in the future.');
    }

    const event = await tx.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        organizerId: true,
        venueId: true,
        status: true,
      },
    });

    if (!event) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found.');
    }

    assertOwnership(event.organizerId, actor, 'event');

    if (event.status === 'ARCHIVED') {
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        'Cannot add showtimes to an archived event.',
      );
    }

    const seats = await tx.seat.findMany({
      where: { venueId: event.venueId },
      select: { id: true, section: true },
    });

    if (seats.length === 0) {
      throw new AppError(
        400,
        'VENUE_HAS_NO_SEATS',
        'Cannot create showtime before generating physical seats for the venue.',
      );
    }

    const venueSections = new Set(seats.map((s) => s.section.toLowerCase()));
    for (const item of input.sectionPrices) {
      if (!venueSections.has(item.section.toLowerCase())) {
        throw new AppError(
          400,
          'UNKNOWN_SECTION_PRICE',
          `Unknown venue section "${item.section}" in sectionPrices.`,
        );
      }
    }

    const showSeatRows: Array<{
      showtimeId: string;
      seatId: string;
      priceMinor: number;
      currencyCode: string;
      status: 'AVAILABLE';
    }> = [];

    const showtime = await tx.showtime.create({
      data: {
        eventId: event.id,
        startsAt: startsAtDate,
        holdDurationSeconds: FIXED_HOLD_DURATION_SECONDS,
        status: input.status,
      },
      select: {
        id: true,
        eventId: true,
        startsAt: true,
        holdDurationSeconds: true,
        status: true,
        createdAt: true,
      },
    });

    for (const seat of seats) {
      const priceMinor = priceMap.get(seat.section.toLowerCase());
      if (priceMinor === undefined) {
        throw new AppError(
          400,
          'MISSING_SECTION_PRICE',
          `Missing priceMinor for venue section "${seat.section}".`,
        );
      }
      showSeatRows.push({
        showtimeId: showtime.id,
        seatId: seat.id,
        priceMinor,
        currencyCode: 'INR',
        status: 'AVAILABLE',
      });
    }

    await tx.showSeat.createMany({
      data: showSeatRows,
    });

    return {
      showtime,
      seatCount: showSeatRows.length,
    };
  });

  return {
    id: result.showtime.id,
    eventId: result.showtime.eventId,
    startsAt: result.showtime.startsAt.toISOString(),
    holdDurationSeconds: result.showtime.holdDurationSeconds,
    status: result.showtime.status,
    seatCount: result.seatCount,
    currencyCode: 'INR',
    createdAt: result.showtime.createdAt.toISOString(),
  };
}

export async function publishOrganizerEvent(
  eventId: string,
  actor: AuthActor,
): Promise<OrganizerEventDto> {
  const updated = await prisma.$transaction(async (tx) => {
    const lockedEvents = await tx.$queryRaw<
      Array<{
        id: string;
        organizer_id: string;
        venue_id: string;
        slug: string;
        title: string;
        category: string;
        description: string;
        status: EventStatus;
        created_at: Date;
        db_now: Date;
      }>
    >`
      SELECT
        id,
        organizer_id,
        venue_id,
        slug,
        title,
        category,
        description,
        status,
        created_at,
        NOW() AS db_now
      FROM events
      WHERE id = ${eventId}::uuid
      FOR UPDATE
    `;

    const current = lockedEvents[0];
    if (!current) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found.');
    }

    assertOwnership(current.organizer_id, actor, 'event');

    if (current.status === 'ARCHIVED') {
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        'Archived events cannot be published.',
      );
    }

    if (current.status === 'PUBLISHED') {
      return {
        id: current.id,
        organizerId: current.organizer_id,
        venueId: current.venue_id,
        slug: current.slug,
        title: current.title,
        category: current.category,
        description: current.description,
        status: current.status,
        createdAt: current.created_at,
      };
    }

    const venueSeatCount = await tx.seat.count({
      where: { venueId: current.venue_id },
    });

    if (venueSeatCount === 0) {
      throw new AppError(
        400,
        'EVENT_NOT_READY',
        'Cannot publish an event whose venue has no physical seats.',
      );
    }

    const showtimeInventoryChecks = await tx.$queryRaw<
      Array<{
        id: string;
        total_show_seats: number;
        matching_venue_seats: number;
      }>
    >`
      SELECT
        st.id,
        COUNT(ss.id)::int AS total_show_seats,
        COUNT(ss.id) FILTER (WHERE s.venue_id = ${current.venue_id}::uuid)::int AS matching_venue_seats
      FROM showtimes st
      LEFT JOIN show_seats ss ON ss.showtime_id = st.id
      LEFT JOIN seats s ON s.id = ss.seat_id
      WHERE st.event_id = ${current.id}::uuid
        AND st.status IN ('SCHEDULED', 'ON_SALE')
        AND st.starts_at > ${current.db_now}
      GROUP BY st.id
    `;

    const hasReadyShowtime = showtimeInventoryChecks.some(
      (show) =>
        show.total_show_seats === venueSeatCount &&
        show.matching_venue_seats === venueSeatCount,
    );

    if (!hasReadyShowtime) {
      throw new AppError(
        400,
        'EVENT_NOT_READY',
        'Event must have at least one upcoming showtime with complete ShowSeat inventory before publishing.',
      );
    }

    return tx.event.update({
      where: { id: current.id },
      data: { status: 'PUBLISHED' },
      select: {
        id: true,
        organizerId: true,
        venueId: true,
        slug: true,
        title: true,
        category: true,
        description: true,
        status: true,
        createdAt: true,
      },
    });
  });

  return mapEventDto(updated);
}

export async function listOrganizerEvents(
  actor: AuthActor,
  statusFilter?: EventStatus,
): Promise<OrganizerEventListItemDto[]> {
  const rows = await prisma.event.findMany({
    where: {
      ...(actor.role === 'ADMIN' ? {} : { organizerId: actor.userId }),
      ...(statusFilter ? { status: statusFilter } : {}),
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      organizerId: true,
      venueId: true,
      slug: true,
      title: true,
      category: true,
      description: true,
      status: true,
      createdAt: true,
      venue: {
        select: {
          id: true,
          name: true,
          city: true,
        },
      },
      _count: {
        select: {
          showtimes: true,
        },
      },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    organizerId: row.organizerId,
    venueId: row.venueId,
    slug: row.slug,
    title: row.title,
    category: row.category,
    description: row.description,
    status: row.status,
    showtimeCount: row._count.showtimes,
    createdAt: row.createdAt.toISOString(),
    venue: row.venue,
  }));
}

interface EventShowtimeAggRow {
  id: string;
  event_id: string;
  starts_at: Date;
  hold_duration_seconds: number;
  status: 'SCHEDULED' | 'ON_SALE' | 'CLOSED';
  created_at: Date;
  total_seats: number;
  available_seats: number;
  held_seats: number;
  booked_seats: number;
}

export async function listEventShowtimes(
  eventId: string,
  actor: AuthActor,
): Promise<OrganizerShowtimeListItemDto[]> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, organizerId: true },
  });

  if (!event) {
    throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found.');
  }

  assertOwnership(event.organizerId, actor, 'event');

  // Derive effective AVAILABLE vs HELD counts using PostgreSQL NOW() without mutating rows.
  const rows = await prisma.$queryRaw<EventShowtimeAggRow[]>`
    SELECT
      st.id,
      st.event_id,
      st.starts_at,
      st.hold_duration_seconds,
      st.status::text AS status,
      st.created_at,
      COUNT(ss.id)::int AS total_seats,
      COUNT(ss.id) FILTER (
        WHERE ss.status = 'AVAILABLE'
           OR (ss.status = 'HELD' AND ss.hold_expires_at <= NOW())
      )::int AS available_seats,
      COUNT(ss.id) FILTER (
        WHERE ss.status = 'HELD' AND ss.hold_expires_at > NOW()
      )::int AS held_seats,
      COUNT(ss.id) FILTER (WHERE ss.status = 'BOOKED')::int AS booked_seats
    FROM showtimes st
    LEFT JOIN show_seats ss ON ss.showtime_id = st.id
    WHERE st.event_id = ${eventId}::uuid
    GROUP BY st.id
    ORDER BY st.starts_at ASC
  `;

  return rows.map((row) => {
    const totalSeats = Number(row.total_seats);
    const bookedSeats = Number(row.booked_seats);
    return {
      id: row.id,
      eventId: row.event_id,
      startsAt: row.starts_at.toISOString(),
      holdDurationSeconds: row.hold_duration_seconds,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      seatSummary: {
        totalSeats,
        availableSeats: Number(row.available_seats),
        heldSeats: Number(row.held_seats),
        bookedSeats,
        fillRatePercent:
          totalSeats > 0 ? Math.round((bookedSeats / totalSeats) * 10000) / 100 : 0,
      },
    };
  });
}
