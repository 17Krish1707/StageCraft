import { createBrowserRouter } from 'react-router-dom';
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
]);
