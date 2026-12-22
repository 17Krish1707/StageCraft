import { prisma } from '../../config/prisma.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import type {
  ListEventsQuery,
  PublicEventDetailResponse,
  PublicEventDto,
  PublicEventListResponse,
} from './events.schema.js';

function buildPublicEventSelect(now: Date) {
  return {
    id: true,
    slug: true,
    title: true,
    category: true,
    description: true,
    createdAt: true,
    venue: {
      select: {
        id: true,
        name: true,
        city: true,
        address: true,
      },
    },
    showtimes: {
      where: {
        status: {
          in: ['SCHEDULED', 'ON_SALE'] as Array<'SCHEDULED' | 'ON_SALE'>,
        },
        startsAt: {
          gt: now,
        },
      },
      orderBy: {
        startsAt: 'asc' as const,
      },
      select: {
        id: true,
        startsAt: true,
        status: true,
        holdDurationSeconds: true,
      },
    },
  } satisfies Prisma.EventSelect;
}

type SelectedEventRecord = Prisma.EventGetPayload<{
  select: ReturnType<typeof buildPublicEventSelect>;
}>;

interface ShowtimePriceSummary {
  minPriceMinor: number | null;
  maxPriceMinor: number | null;
  currencyCode: string;
}

async function fetchShowtimePriceSummaries(
  showtimeIds: string[],
): Promise<Map<string, ShowtimePriceSummary>> {
  const summaries = new Map<string, ShowtimePriceSummary>();
  if (showtimeIds.length === 0) {
    return summaries;
  }

  const grouped = await prisma.showSeat.groupBy({
    by: ['showtimeId', 'currencyCode'],
    where: {
      showtimeId: { in: showtimeIds },
    },
    _min: { priceMinor: true },
    _max: { priceMinor: true },
  });

  for (const row of grouped) {
    summaries.set(row.showtimeId, {
      minPriceMinor: row._min.priceMinor,
      maxPriceMinor: row._max.priceMinor,
      currencyCode: row.currencyCode,
    });
  }

  return summaries;
}

function mapEventToPublicDto(
  record: SelectedEventRecord,
  priceMap: Map<string, ShowtimePriceSummary>,
): PublicEventDto {
  return {
    id: record.id,
    slug: record.slug,
    title: record.title,
    category: record.category,
    description: record.description,
    createdAt: record.createdAt.toISOString(),
    venue: {
      id: record.venue.id,
      name: record.venue.name,
      city: record.venue.city,
      address: record.venue.address,
    },
    showtimes: record.showtimes.map((show) => {
      const price = priceMap.get(show.id);
      return {
        id: show.id,
        startsAt: show.startsAt.toISOString(),
        status: show.status as 'SCHEDULED' | 'ON_SALE',
        holdDurationSeconds: show.holdDurationSeconds,
        minPriceMinor: price?.minPriceMinor ?? null,
        maxPriceMinor: price?.maxPriceMinor ?? null,
        currencyCode: price?.currencyCode ?? 'INR',
      };
    }),
  };
}

export async function listPublishedEvents(
  query: ListEventsQuery,
): Promise<PublicEventListResponse> {
  const where: Prisma.EventWhereInput = {
    status: 'PUBLISHED',
    ...(query.category
      ? { category: { equals: query.category, mode: 'insensitive' } }
      : {}),
    ...(query.city
      ? { venue: { city: { equals: query.city, mode: 'insensitive' } } }
      : {}),
    ...(query.q
      ? {
          OR: [
            { title: { contains: query.q, mode: 'insensitive' } },
            { venue: { name: { contains: query.q, mode: 'insensitive' } } },
            { venue: { city: { contains: query.q, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const now = new Date();
  const select = buildPublicEventSelect(now);

  const [total, records] = await Promise.all([
    prisma.event.count({ where }),
    prisma.event.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip,
      take: query.limit,
      select,
    }),
  ]);

  const showtimeIds = records.flatMap((event) => event.showtimes.map((s) => s.id));
  const priceMap = await fetchShowtimePriceSummaries(showtimeIds);

  const totalPages = total === 0 ? 0 : Math.ceil(total / query.limit);

  return {
    events: records.map((record) => mapEventToPublicDto(record, priceMap)),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
  };
}

export async function getPublishedEventBySlug(
  slug: string,
): Promise<PublicEventDetailResponse> {
  const select = buildPublicEventSelect(new Date());
  const record = await prisma.event.findFirst({
    where: {
      slug,
      status: 'PUBLISHED',
    },
    select,
  });

  if (!record) {
    throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found.');
  }

  const showtimeIds = record.showtimes.map((s) => s.id);
  const priceMap = await fetchShowtimePriceSummaries(showtimeIds);

  return {
    event: mapEventToPublicDto(record, priceMap),
  };
}
