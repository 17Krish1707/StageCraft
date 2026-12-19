import type { EventItem } from './types';

export const MOCK_EVENTS: EventItem[] = [
  {
    id: 'evt_01',
    slug: 'tansen-in-blue-midnight-ragas',
    title: 'Tansen in Blue: Midnight Ragas & Brass',
    subtitle: 'A twelve-piece chamber ensemble reimagining Hindustani night ragas with muted brass and upright bass.',
    category: 'Classical & Jazz',
    description:
      'Recorded nowhere and performed in the round at Mumbai’s historic Royal Opera House, Tansen in Blue brings together sarod maestro Devraj Sen and the Bombay Brass Quartet for an intimate acoustic evening without stage amplification.',
    editorialNote: 'Acoustic Performance • Doors open 45 minutes prior • No late entry after the first alap.',
    durationMinutes: 110,
    language: 'Instrumental / Hindustani',
    ageAdvisory: 'Ages 10+',
    imageUrl:
      'https://images.unsplash.com/photo-1511192336575-5a79af67a629?auto=format&fit=crop&w=1400&q=80',
    fallbackTone: '#25211D',
    featured: true,
    venue: {
      id: 'ven_01',
      name: 'Royal Opera House',
      city: 'Mumbai',
      address: 'Mama Parmanand Marg, Girgaon, Mumbai 400004',
      capacityLabel: '575 Seats • Heritage Proscenium',
    },
    showtimes: [
      {
        id: 'show_01',
        eventId: 'evt_01',
        startsAt: '2026-12-24T19:30:00+05:30',
        hallLabel: 'Main Auditorium',
        minPriceMinor: 120000,
        maxPriceMinor: 320000,
        availableCount: 54,
      },
      {
        id: 'show_02',
        eventId: 'evt_01',
        startsAt: '2026-12-25T20:00:00+05:30',
        hallLabel: 'Main Auditorium',
        minPriceMinor: 120000,
        maxPriceMinor: 320000,
        availableCount: 41,
      },
    ],
  },
  {
    id: 'evt_02',
    slug: 'the-glass-observatory-play',
    title: 'The Glass Observatory',
    subtitle: 'A two-act chamber drama set inside a crumbling 1970s meteorological station in the Nilgiris.',
    category: 'Theater',
    description:
      'Written and directed by Kavita Krishnan, The Glass Observatory follows two cartographers snowed in during an unseasonal monsoon as old telegrams resurface.',
    editorialNote: 'Winner of the 2026 Mahindra Stage Citation • 15-minute intermission.',
    durationMinutes: 125,
    language: 'English',
    ageAdvisory: 'Ages 14+',
    imageUrl:
      'https://images.unsplash.com/photo-1507676184212-d03ab07a01bf?auto=format&fit=crop&w=1200&q=80',
    fallbackTone: '#2E2623',
    venue: {
      id: 'ven_02',
      name: 'Ranga Shankara',
      city: 'Bengaluru',
      address: '36/2, 8th Cross, JP Nagar 2nd Phase, Bengaluru 560078',
      capacityLabel: '320 Seats • Thrust Stage',
    },
    showtimes: [
      {
        id: 'show_03',
        eventId: 'evt_02',
        startsAt: '2026-12-26T19:00:00+05:30',
        hallLabel: 'Main Thrust Stage',
        minPriceMinor: 80000,
        maxPriceMinor: 200000,
        availableCount: 62,
      },
      {
        id: 'show_04',
        eventId: 'evt_02',
        startsAt: '2026-12-27T16:30:00+05:30',
        hallLabel: 'Main Thrust Stage',
        minPriceMinor: 80000,
        maxPriceMinor: 200000,
        availableCount: 48,
      },
    ],
  },
  {
    id: 'evt_03',
    slug: 'monsoon-tapes-indie-session',
    title: 'Monsoon Tapes: Analog Synth & Vocals',
    subtitle: 'An intimate quadraphonic listening concert featuring tape loops, Rhodes piano, and ambient folk.',
    category: 'Indie Live',
    description:
      'Bengaluru collective Rainshadow presents their third studio record live with four-corner speaker arrays and live 16mm film projections.',
    editorialNote: 'Seated listening format • 16mm projection throughout.',
    durationMinutes: 90,
    language: 'English / Hindi',
    ageAdvisory: 'All Ages',
    imageUrl:
      'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?auto=format&fit=crop&w=1200&q=80',
    fallbackTone: '#1F2429',
    venue: {
      id: 'ven_03',
      name: 'Kamani Auditorium',
      city: 'New Delhi',
      address: '1 Copernicus Marg, Mandi House, New Delhi 110001',
      capacityLabel: '600 Seats • Concert Hall',
    },
    showtimes: [
      {
        id: 'show_05',
        eventId: 'evt_03',
        startsAt: '2026-12-28T20:00:00+05:30',
        hallLabel: 'Grand Hall',
        minPriceMinor: 100000,
        maxPriceMinor: 250000,
        availableCount: 70,
      },
    ],
  },
  {
    id: 'evt_04',
    slug: 'cities-of-brick-and-water',
    title: 'Cities of Brick & Water: An Evening Essay',
    subtitle: 'Architects, historians, and urbanists trace the disappearing stepwells and canals of South Asia.',
    category: 'Talks & Essays',
    description:
      'A curated symposium of three 25-minute visual essays followed by an unmoderated stage conversation with audience Q&A.',
    editorialNote: 'Includes printed monograph booklet at entry.',
    durationMinutes: 105,
    language: 'English',
    ageAdvisory: 'All Ages',
    imageUrl:
      'https://images.unsplash.com/photo-1475721027785-f74eccf877e2?auto=format&fit=crop&w=1200&q=80',
    fallbackTone: '#2B2824',
    venue: {
      id: 'ven_04',
      name: 'Gyan Manch',
      city: 'Kolkata',
      address: '11 Pretoria Street, Elgin, Kolkata 700071',
      capacityLabel: '400 Seats • Lecture Theater',
    },
    showtimes: [
      {
        id: 'show_06',
        eventId: 'evt_04',
        startsAt: '2026-12-29T18:30:00+05:30',
        hallLabel: 'Main Lecture Hall',
        minPriceMinor: 60000,
        maxPriceMinor: 150000,
        availableCount: 80,
      },
    ],
  },
  {
    id: 'evt_05',
    slug: 'letters-from-calcutta-quartet',
    title: 'Letters from Calcutta: String Quartet',
    subtitle: 'Chamber works by contemporary Indian composers alongside Shostakovich Quartet No. 8.',
    category: 'Classical & Jazz',
    description:
      'Four soloists convene for a winter residency exploring counterpoint, folk motifs, and late-night chamber repertoire.',
    editorialNote: 'Formal acoustic hall • Phones silenced at lobby.',
    durationMinutes: 95,
    language: 'Instrumental',
    ageAdvisory: 'Ages 8+',
    imageUrl:
      'https://images.unsplash.com/photo-1465847899084-d164df4dedc6?auto=format&fit=crop&w=1200&q=80',
    fallbackTone: '#29221E',
    venue: {
      id: 'ven_01',
      name: 'Royal Opera House',
      city: 'Mumbai',
      address: 'Mama Parmanand Marg, Girgaon, Mumbai 400004',
      capacityLabel: '575 Seats • Heritage Proscenium',
    },
    showtimes: [
      {
        id: 'show_07',
        eventId: 'evt_05',
        startsAt: '2026-12-30T19:30:00+05:30',
        hallLabel: 'Main Auditorium',
        minPriceMinor: 120000,
        maxPriceMinor: 320000,
        availableCount: 58,
      },
    ],
  },
];

export function findEventBySlug(slug: string): EventItem | undefined {
  return MOCK_EVENTS.find((evt) => evt.slug === slug);
}

export function findShowtimeById(event: EventItem, showId: string) {
  return event.showtimes.find((s) => s.id === showId) ?? event.showtimes[0];
}
