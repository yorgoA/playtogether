// Heaven: every player traces the same S on their phone. The server scores the points they sent, so the
// phones and the TV draw the S from here too. Coordinates run from 0 to 100, y downwards.

// Half the width of the lane the S is drawn in.
export const laneWidth = 8;
// How much of the S a trace must cover before it counts as finished.
export const finishCoverage = 0.9;
// A trace sends at most this many numbers (x, y, x, y, …).
export const maxTraceValues = 600;
// Each point drawn outside the lane adds this much to a player's time, as a share of all points.
export const missPenaltyMs = 10000;

type Point = [number, number];

function arc(cx: number, cy: number, r: number, from: number, to: number, steps: number): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy - r * Math.sin(a)] as Point;
  });
}

// Top bowl counter-clockwise from its upper right to the middle, then the bottom bowl clockwise to its lower left.
const sPath: Point[] = [...arc(50, 29, 21, 25, 270, 50), ...arc(50, 71, 21, 90, -155, 50).slice(1)];

// The S as an SVG path, for drawing it.
export const sPathD = 'M' + sPath.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L');

function toPoints(values: readonly number[]): Point[] {
  const points: Point[] = [];
  for (let i = 0; i + 1 < values.length; i += 2) points.push([values[i], values[i + 1]]);
  return points;
}

function segmentDistance([px, py]: Point, [ax, ay]: Point, [bx, by]: Point) {
  const dx = bx - ax,
    dy = by - ay,
    length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

const distanceToS = (point: Point) =>
  Math.min(...sPath.slice(1).map((end, i) => segmentDistance(point, sPath[i], end)));

// Points further apart than this are a new stroke, not a line between them.
const jump = 15;

// How much of the S the trace went along (coverage) and how much of the trace stayed in the lane (accuracy),
// both from 0 to 1.
export function scoreTrace(values: readonly number[]) {
  const points = toPoints(values);
  if (!points.length) return { coverage: 0, accuracy: 0 };
  const inside = points.filter((point) => distanceToS(point) <= laneWidth).length;
  const strokes: [Point, Point][] = points.map((point, i) => {
    const before = points[i - 1];
    return before && Math.hypot(point[0] - before[0], point[1] - before[1]) <= jump ? [before, point] : [point, point];
  });
  const covered = sPath.filter((target) => strokes.some(([a, b]) => segmentDistance(target, a, b) <= laneWidth));
  return { coverage: covered.length / sPath.length, accuracy: inside / points.length };
}

// The S itself, as a trace that covers it perfectly.
export const perfectTrace = () => sPath.flatMap(([x, y]) => [Math.round(x), Math.round(y)]);
