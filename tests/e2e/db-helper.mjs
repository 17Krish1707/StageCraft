import { prisma, disconnectPrisma } from '../../apps/api/dist/config/prisma.js';
import { hashPassword } from '../../apps/api/dist/modules/auth/auth.service.js';
import { provisionOrganizerAccount } from '../../apps/api/dist/modules/auth/provision-organizer.js';

const action = process.argv[2];
const rawPayload = process.argv[3];
const payload = rawPayload ? JSON.parse(rawPayload) : {};

try {
  if (action === 'provision-organizer') {
    const result = await provisionOrganizerAccount({
      name: payload.name,
      email: payload.email,
      password: payload.password,
    });
    console.log(JSON.stringify({ id: result.user.id, email: result.user.email }));
  } else if (action === 'create-customer') {
    const passwordHash = await hashPassword(payload.password);
    const user = await prisma.user.create({
      data: {
        name: payload.name,
        email: payload.email,
        passwordHash,
        role: 'CUSTOMER',
      },
      select: { id: true, email: true },
    });
    console.log(JSON.stringify(user));
  } else if (action === 'find-ids') {
    const venue = payload.venueName
      ? await prisma.venue.findFirst({ where: { name: payload.venueName }, select: { id: true } })
      : null;
    const event = payload.eventSlug
      ? await prisma.event.findUnique({ where: { slug: payload.eventSlug }, select: { id: true } })
      : null;
    const showtime = event
      ? await prisma.showtime.findFirst({ where: { eventId: event.id }, select: { id: true } })
      : null;
    console.log(
      JSON.stringify({
        venueId: venue?.id ?? null,
        eventId: event?.id ?? null,
        showtimeId: showtime?.id ?? null,
      }),
    );
  } else if (action === 'cleanup') {
    const { emails } = payload;
    if (Array.isArray(emails) && emails.length > 0) {
      const users = await prisma.user.findMany({
        where: { email: { in: emails } },
        select: { id: true },
      });
      const userIds = users.map((u) => u.id);
      if (userIds.length > 0) {
        const events = await prisma.event.findMany({
          where: { organizerId: { in: userIds } },
          select: { id: true },
        });
        const eventIds = events.map((e) => e.id);
        if (eventIds.length > 0) {
          const bookings = await prisma.booking.findMany({
            where: { showtime: { eventId: { in: eventIds } } },
            select: { id: true },
          });
          const bookingIds = bookings.map((b) => b.id);
          if (bookingIds.length > 0) {
            await prisma.refund.deleteMany({
              where: { paymentTransaction: { paymentAttempt: { bookingId: { in: bookingIds } } } },
            });
            await prisma.paymentTransaction.deleteMany({
              where: { paymentAttempt: { bookingId: { in: bookingIds } } },
            });
            await prisma.paymentAttempt.deleteMany({ where: { bookingId: { in: bookingIds } } });
            await prisma.bookingItem.deleteMany({ where: { bookingId: { in: bookingIds } } });
            await prisma.showSeat.updateMany({
              where: { currentBookingId: { in: bookingIds } },
              data: { status: 'AVAILABLE', currentBookingId: null, holdExpiresAt: null },
            });
            await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
          }
          await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
        }
        await prisma.venue.deleteMany({ where: { organizerId: { in: userIds } } });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    }
    console.log(JSON.stringify({ cleaned: true }));
  } else {
    throw new Error(`Unknown action: ${action}`);
  }
} finally {
  await disconnectPrisma();
}
