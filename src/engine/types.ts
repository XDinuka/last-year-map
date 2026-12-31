export interface LatLon { lat: number; lon: number }
export interface Point extends LatLon { t: number }
export interface Visit extends LatLon { start: number; end: number }
export interface Move { start: number; end: number; from: LatLon; to: LatLon; km: number; type: string }

/** One year of Timeline data in the internal, format-independent model. */
export interface TimelineData {
  points: Point[];
  visits: Visit[];
  moves: Move[];
  /** UTC offset in minutes from time `t` onwards, sorted by `t`. */
  offsets: { t: number; min: number }[];
}

export interface Trip {
  /** Stable for the same input: the trip's start time. */
  id: string;
  start: number;
  end: number;
  km: number;
  /** Greatest distance from home, km. */
  reach: number;
  pieces: Piece[];
  stops: Stop[];
  destination: LatLon & { name: string; t: number };
  /** ISO country code of the destination, '' at sea. */
  country: string;
  abroad: boolean;
  /** Gets its own camera tour rather than being drawn in the main view. */
  tour: boolean;
}
export interface Piece { flight: boolean; points: Point[] }
export interface Stop extends LatLon { start: number; end: number; name: string; country: string }

export interface City extends LatLon { name: string; pop: number; cc: string }

export interface PhotoInput {
  id: string;
  /** Capture time, ms since epoch. */
  t: number;
  lat?: number;
  lon?: number;
}
/** `t` and place resolved against the trips; `trip` is an index into the shown trips. */
export interface PhotoPlacement extends PhotoInput { trip: number; atHome: boolean }

export interface Settings { title: string; closing: string; seconds: number }

/** `s` is pixels per world width; the centre lands on ANCHOR. */
export interface Camera { x: number; y: number; s: number }
export type Vec = [number, number];
