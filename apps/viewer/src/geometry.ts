/** The sequence axis is the only organising dimension, so every measurement is derived from one pitch. */
export const PITCH = 84

/** The channel rail: rule names sit to the left of the plot, the way an analyser labels its inputs. */
export const RAIL = 224

export const RULER_TOP = 10
export const RULER_HEIGHT = 18
export const TRACK_TOP = RULER_TOP + RULER_HEIGHT + 6
export const TRACK_HEIGHT = 42
export const LANES_TOP = TRACK_TOP + TRACK_HEIGHT + 8
export const LANE_HEIGHT = 42
export const LANE_GAP = 3

export function xOf(seq: number): number {
  return RAIL + seq * PITCH + PITCH / 2
}

export function laneTop(index: number): number {
  return LANES_TOP + index * (LANE_HEIGHT + LANE_GAP)
}

export function plotHeight(lanes: number): number {
  return laneTop(lanes) + 12
}

export function plotWidth(lastSeq: number): number {
  return RAIL + (lastSeq + 1) * PITCH + 12
}

/** The nearest event to a horizontal position, which is what dragging the cursor snaps to. */
export function seqAt(x: number, lastSeq: number): number {
  const raw = Math.floor((x - RAIL) / PITCH)
  return Math.min(lastSeq, Math.max(0, raw))
}

/** A run of events as a left edge and a width, inclusive of both ends. */
export function spanOf(from: number, to: number): { left: number; width: number } {
  return { left: RAIL + from * PITCH, width: (to - from + 1) * PITCH }
}
