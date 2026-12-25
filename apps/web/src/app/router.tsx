import { createBrowserRouter } from 'react-router-dom';
import { LoginPage } from '../features/auth/LoginPage';
import { RegisterPage } from '../features/auth/RegisterPage';
import { RequireCustomerAuth } from '../features/auth/RequireCustomerAuth';
import { MyBookingsPage } from '../features/bookings/MyBookingsPage';
import { BookingConfirmationPage } from '../features/checkout/BookingConfirmationPage';
import { CheckoutPage } from '../features/checkout/CheckoutPage';
import { DiscoveryPage } from '../features/discovery/DiscoveryPage';
import { EventDetailPage } from '../features/event-details/EventDetailPage';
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
]);
