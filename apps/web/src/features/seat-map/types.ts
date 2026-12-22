export type SeatInventoryStatus = 'AVAILABLE' | 'HELD_BY_OTHERS' | 'BOOKED';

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
