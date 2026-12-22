import type { SeatInventoryStatus, SeatNode, SeatSectionMeta, ShowSeatMapData } from '../types';

const SECTIONS: SeatSectionMeta[] = [
  {
    id: 'sec_orchestra',
    name: 'Orchestra Front',
    tierLabel: 'Tier I',
    priceMinor: 320000, // ₹3,200
    currencyCode: 'INR',
  },
  {
    id: 'sec_dress',
    name: 'Dress Circle',
    tierLabel: 'Tier II',
    priceMinor: 200000, // ₹2,000
    currencyCode: 'INR',
  },
  {
    id: 'sec_balcony',
    name: 'Upper Balcony',
    tierLabel: 'Tier III',
    priceMinor: 120000, // ₹1,200
    currencyCode: 'INR',
  },
];

function computeSeededStatus(rowIdx: number, seatNum: number, showOffset: number): SeatInventoryStatus {
  const hash = (rowIdx * 17 + seatNum * 31 + showOffset * 13) % 19;
  if (hash === 2 || hash === 7 || hash === 14) return 'BOOKED';
  if (hash === 5 || hash === 11) return 'HELD_BY_OTHERS';
  return 'AVAILABLE';
}

/**
 * Generates a realistic architectural theatre seat layout with:
 * - Stage at the top
 * - Center aisle separating Left & Right blocks
 * - Multiple sections (Orchestra Front, Dress Circle, Upper Balcony)
 * - Accessible seats marked independently of inventory status
 */
export function getMockSeatMap(showtimeId: string): ShowSeatMapData {
  const showOffset = showtimeId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const seats: SeatNode[] = [];

  const seatGapX = 38;
  const aisleGap = 52;
  const rowGapY = 42;
  const leftMargin = 108;

  // Section 1: Orchestra Front (Rows A-C, 12 seats per row: 6 left + aisle + 6 right)
  const orchestraRows = ['A', 'B', 'C'];
  orchestraRows.forEach((rowLabel, rIdx) => {
    const y = 135 + rIdx * rowGapY;
    for (let s = 1; s <= 12; s++) {
      const aisleOffset = s > 6 ? aisleGap : 0;
      const x = leftMargin + (s - 1) * seatGapX + aisleOffset;
      const isAccessible = rowLabel === 'C' && (s === 1 || s === 12);
      seats.push({
        id: `${showtimeId}_${rowLabel}_${s}`,
        sectionId: 'sec_orchestra',
        sectionName: 'Orchestra Front',
        rowLabel,
        seatNumber: s,
        label: `${rowLabel}${s}`,
        x,
        y,
        priceMinor: SECTIONS[0].priceMinor,
        currencyCode: 'INR',
        status: computeSeededStatus(rIdx, s, showOffset),
        isAccessible,
      });
    }
  });

  // Section 2: Dress Circle (Rows D-F, 14 seats per row: 7 left + aisle + 7 right)
  const dressRows = ['D', 'E', 'F'];
  dressRows.forEach((rowLabel, rIdx) => {
    const y = 295 + rIdx * rowGapY;
    const rowLeftMargin = leftMargin - seatGapX;
    for (let s = 1; s <= 14; s++) {
      const aisleOffset = s > 7 ? aisleGap : 0;
      const x = rowLeftMargin + (s - 1) * seatGapX + aisleOffset;
      const isAccessible = rowLabel === 'D' && (s === 7 || s === 8);
      seats.push({
        id: `${showtimeId}_${rowLabel}_${s}`,
        sectionId: 'sec_dress',
        sectionName: 'Dress Circle',
        rowLabel,
        seatNumber: s,
        label: `${rowLabel}${s}`,
        x,
        y,
        priceMinor: SECTIONS[1].priceMinor,
        currencyCode: 'INR',
        status: computeSeededStatus(rIdx + 3, s, showOffset),
        isAccessible,
      });
    }
  });

  // Section 3: Upper Balcony (Rows G-H, 14 seats per row)
  const balconyRows = ['G', 'H'];
  balconyRows.forEach((rowLabel, rIdx) => {
    const y = 455 + rIdx * rowGapY;
    const rowLeftMargin = leftMargin - seatGapX;
    for (let s = 1; s <= 14; s++) {
      const aisleOffset = s > 7 ? aisleGap : 0;
      const x = rowLeftMargin + (s - 1) * seatGapX + aisleOffset;
      const isAccessible = rowLabel === 'G' && (s === 1 || s === 14);
      seats.push({
        id: `${showtimeId}_${rowLabel}_${s}`,
        sectionId: 'sec_balcony',
        sectionName: 'Upper Balcony',
        rowLabel,
        seatNumber: s,
        label: `${rowLabel}${s}`,
        x,
        y,
        priceMinor: SECTIONS[2].priceMinor,
        currencyCode: 'INR',
        status: computeSeededStatus(rIdx + 6, s, showOffset),
        isAccessible,
      });
    }
  });

  return {
    showtimeId,
    stageLabel: 'STAGE / PROSCENIUM',
    viewBoxWidth: 720,
    viewBoxHeight: 560,
    sections: SECTIONS,
    seats,
  };
}
