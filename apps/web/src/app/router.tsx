import { createBrowserRouter } from 'react-router-dom';
import { LoginPage } from '../features/auth/LoginPage';
import { RegisterPage } from '../features/auth/RegisterPage';
import { RequireCustomerAuth } from '../features/auth/RequireCustomerAuth';
import { RequireOrganizerAuth } from '../features/auth/RequireOrganizerAuth';
import { MyBookingsPage } from '../features/bookings/MyBookingsPage';
import { BookingConfirmationPage } from '../features/checkout/BookingConfirmationPage';
import { CheckoutPage } from '../features/checkout/CheckoutPage';
import { DiscoveryPage } from '../features/discovery/DiscoveryPage';
import { EventDetailPage } from '../features/event-details/EventDetailPage';
import { OrganizerAnalyticsPage } from '../features/organizer/OrganizerAnalyticsPage';
import { OrganizerEventDetailPage } from '../features/organizer/OrganizerEventDetailPage';
import { OrganizerEventsPage } from '../features/organizer/OrganizerEventsPage';
import { OrganizerOverviewPage } from '../features/organizer/OrganizerOverviewPage';
import { OrganizerVenuesPage } from '../features/organizer/OrganizerVenuesPage';
import { ShowtimeMonitorPage } from '../features/organizer/ShowtimeMonitorPage';
import { VenueBuilderPage } from '../features/organizer/VenueBuilderPage';
import { SeatMapPage } from '../features/seat-map/SeatMapPage';

export const router = createBrowserRouter([
  {
    path: '/',
    element: <DiscoveryPage />,
  },
  {
    path: '/events/:slug',
    element: <EventDetailPage />,
  },
  {
    path: '/events/:slug/shows/:showId/seats',
    element: <SeatMapPage />,
  },
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    path: '/register',
    element: <RegisterPage />,
  },
  {
    path: '/account/bookings',
    element: (
      <RequireCustomerAuth>
        <MyBookingsPage />
      </RequireCustomerAuth>
    ),
  },
  {
    path: '/bookings/:bookingId/checkout',
    element: (
      <RequireCustomerAuth>
        <CheckoutPage />
      </RequireCustomerAuth>
    ),
  },
  {
    path: '/bookings/:bookingId',
    element: (
      <RequireCustomerAuth>
        <BookingConfirmationPage />
      </RequireCustomerAuth>
    ),
  },
  {
    path: '/organizer',
    element: (
      <RequireOrganizerAuth>
        <OrganizerOverviewPage />
      </RequireOrganizerAuth>
    ),
  },
  {
    path: '/organizer/venues',
    element: (
      <RequireOrganizerAuth>
        <OrganizerVenuesPage />
      </RequireOrganizerAuth>
    ),
  },
  {
    path: '/organizer/venues/:id/builder',
    element: (
      <RequireOrganizerAuth>
        <VenueBuilderPage />
      </RequireOrganizerAuth>
    ),
  },
  {
    path: '/organizer/events',
    element: (
      <RequireOrganizerAuth>
        <OrganizerEventsPage />
      </RequireOrganizerAuth>
    ),
  },
  {
    path: '/organizer/events/:eventId',
    element: (
      <RequireOrganizerAuth>
        <OrganizerEventDetailPage />
      </RequireOrganizerAuth>
    ),
  },
  {
    path: '/organizer/shows/:showId/monitor',
    element: (
      <RequireOrganizerAuth>
        <ShowtimeMonitorPage />
      </RequireOrganizerAuth>
    ),
  },
  {
    path: '/organizer/analytics',
    element: (
      <RequireOrganizerAuth>
        <OrganizerAnalyticsPage />
      </RequireOrganizerAuth>
    ),
  },
]);
