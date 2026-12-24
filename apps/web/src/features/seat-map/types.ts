import type { EffectiveSeatStatus } from '../../types/shows';

export type SeatInventoryStatus = EffectiveSeatStatus;

export interface SeatSectionMeta {
  name: string;
  minY: number;
  minPriceMinor: number;
  maxPriceMinor: number;
  currencyCode: string;
}

export interface SeatNode {
  id: string;
  showSeatId: string;
  sectionName: string;
  rowLabel: string;
  seatNumber: string;
  x: number;
  y: number;
  priceMinor: number;
  currencyCode: string;
  status: SeatInventoryStatus;
  isAccessible: boolean;
}

export interface ShowSeatMapData {
  showtimeId: string;
  stageLabel: string;
  viewBoxWidth: number;
  viewBoxHeight: number;
  minSeatX: number;
  maxSeatX: number;
  sections: SeatSectionMeta[];
  seats: SeatNode[];
}
