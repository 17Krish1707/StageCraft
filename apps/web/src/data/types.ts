export type EventCategory =
  | 'All'
  | 'Theater'
  | 'Classical & Jazz'
  | 'Indie Live'
  | 'Talks & Essays';

export type CityName = 'All Cities' | 'Mumbai' | 'Bengaluru' | 'New Delhi' | 'Kolkata';

export type SeatInventoryStatus = 'AVAILABLE' | 'HELD_BY_OTHERS' | 'BOOKED';

export interface Venue {
  id: string;
  name: string;
  city: Exclude<CityName, 'All Cities'>;
  address: string;
  capacityLabel: string;
}

export interface Showtime {
  id: string;
  eventId: string;
  startsAt: string;
  hallLabel: string;
  minPriceMinor: number;
  maxPriceMinor: number;
  availableCount: number;
}

export interface EventItem {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  category: Exclude<EventCategory, 'All'>;
  description: string;
  editorialNote: string;
  durationMinutes: number;
  language: string;
  ageAdvisory: string;
  imageUrl: string;
  fallbackTone: string;
  featured?: boolean;
  venue: Venue;
  showtimes: Showtime[];
}

export interface SeatSectionMeta {
  id: string;
  name: string;
  tierLabel: string;
  priceMinor: number;
  currencyCode: 'INR';
}

export interface SeatNode {
  id: string;
  sectionId: string;
  sectionName: string;
  rowLabel: string;
  seatNumber: number;
  label: string;
  x: number;
  y: number;
  priceMinor: number;
  currencyCode: 'INR';
  status: SeatInventoryStatus;
  isAccessible: boolean;
}

export interface ShowSeatMapData {
  showtimeId: string;
  stageLabel: string;
  viewBoxWidth: number;
  viewBoxHeight: number;
  sections: SeatSectionMeta[];
  seats: SeatNode[];
}
