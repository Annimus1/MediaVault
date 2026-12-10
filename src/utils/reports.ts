import { MediaType } from './enums.js';
import { Media } from './types.js';

export type ReportMediaType = 'movie' | 'serie' | 'anime' | 'videogame' | 'book';

export interface ReportPeriod {
  period: string;
  count: number;
  averageScore: number | null;
}

export interface MostActive {
  granularity: 'month' | 'day';
  value: string;
  count: number;
}

export interface TopRatedMedia {
  _id: string;
  name: string;
  score: number;
  mediaType: string;
  poster: string;
  completedDate: string;
}

export interface MediaTypeBreakdownItem {
  mediaType: string;
  count: number;
  averageScore: number | null;
}

export interface ReportResponse {
  range: { from: string; to: string };
  mediaType: ReportMediaType | null;
  total: number;
  averageScore: number | null;
  periods: ReportPeriod[];
  mostActive: MostActive | null;
  topRated: TopRatedMedia[];
  byMediaType: MediaTypeBreakdownItem[];
}

export interface ReportParams {
  from: string;
  to: string;
  mediaType: ReportMediaType | null;
  granularity: 'month' | 'day';
}

export type ReportMedia = Media & { _id?: unknown };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const YEAR = /^\d{4}$/;
const VALID_MEDIA_TYPES = new Set<string>(Object.values(MediaType));

/**
 * Validates and normalizes the query string for a reports request.
 *
 * @param query - Raw Express query object.
 * @returns The resolved inclusive date range, media type filter and granularity.
 * @throws {TypeError} When the period mode is missing, mixed or invalid.
 */
export function parseReportQuery(query: Record<string, unknown>): ReportParams {
  const year = readParam(query, 'year');
  const from = readParam(query, 'from');
  const to = readParam(query, 'to');
  const rawMediaType = readParam(query, 'mediaType');

  const hasYear = year !== undefined;
  const hasFrom = from !== undefined;
  const hasTo = to !== undefined;

  if (hasYear && (hasFrom || hasTo)) {
    throw new TypeError('Use either "year" or "from"/"to", not both.');
  }

  if (!hasYear && (!hasFrom || !hasTo)) {
    throw new TypeError('Provide either "year" or both "from" and "to".');
  }

  let rangeFrom: string;
  let rangeTo: string;
  let granularity: 'month' | 'day';

  if (hasYear) {
    if (!YEAR.test(year!)) {
      throw new TypeError('"year" must be a four-digit year.');
    }

    rangeFrom = `${year}-01-01`;
    rangeTo = `${year}-12-31`;
    granularity = 'month';
  } else {
    if (!isValidDateOnly(from!) || !isValidDateOnly(to!)) {
      throw new TypeError('"from" and "to" must be dates in YYYY-MM-DD format.');
    }
    if (from! > to!) {
      throw new TypeError('"from" must be before or equal to "to".');
    }

    rangeFrom = from!;
    rangeTo = to!;
    granularity = 'day';
  }

  let mediaType: ReportMediaType | null = null;
  if (rawMediaType !== undefined) {
    const normalized = rawMediaType.toLowerCase();
    if (!VALID_MEDIA_TYPES.has(normalized)) {
      throw new TypeError('Invalid "mediaType".');
    }
    mediaType = normalized as ReportMediaType;
  }

  return { from: rangeFrom, to: rangeTo, mediaType, granularity };
}

/**
 * Builds the aggregated report used by the Reports page.
 *
 * @param media - All media belonging to the authenticated user.
 * @param params - Validated report parameters.
 * @returns The report response payload.
 */
export function buildReport(media: ReportMedia[], params: ReportParams): ReportResponse {
  const entries = media
    .map((item) => ({ item, date: toDateOnly(item.completedDate) }))
    .filter(({ item, date }) => {
      if (!date || date < params.from || date > params.to) return false;
      if (!params.mediaType) return true;
      return String(item.mediaType).toLowerCase() === params.mediaType;
    });

  const total = entries.length;
  const averageScore = averageScoreOf(entries.map(({ item }) => Number(item.score)));

  const periods = buildPeriods(params.from, params.to).map((period) => {
    const inPeriod = entries.filter(({ date }) => date.slice(0, 7) === period);
    return {
      period,
      count: inPeriod.length,
      averageScore: averageScoreOf(inPeriod.map(({ item }) => Number(item.score)))
    };
  });

  const mostActive = buildMostActive(entries, params.granularity);
  const topRated = entries
    .filter(({ item }) => Number(item.score) > 0)
    .sort((a, b) => Number(b.item.score) - Number(a.item.score) || b.date.localeCompare(a.date))
    .slice(0, 3)
    .map(({ item, date }) => ({
      _id: String(item._id ?? ''),
      name: item.name,
      score: Number(item.score),
      mediaType: String(item.mediaType).toLowerCase(),
      poster: item.poster,
      completedDate: date
    }));

  const byMediaType = buildByMediaType(entries, params.mediaType);

  return {
    range: { from: params.from, to: params.to },
    mediaType: params.mediaType,
    total,
    averageScore,
    periods,
    mostActive,
    topRated,
    byMediaType
  };
}

function readParam(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new TypeError(`"${key}" must be a single string value.`);
  }
  return value;
}

function isValidDateOnly(value: string): boolean {
  if (!DATE_ONLY.test(value)) return false;

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function toDateOnly(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function averageScoreOf(scores: number[]): number | null {
  const rated = scores.filter((score) => Number.isFinite(score) && score > 0);
  if (rated.length === 0) return null;

  const mean = rated.reduce((sum, score) => sum + score, 0) / rated.length;
  return Math.round(mean * 100) / 100;
}

function buildPeriods(from: string, to: string): string[] {
  const [startYear, startMonth] = from.slice(0, 7).split('-').map(Number);
  const [endYear, endMonth] = to.slice(0, 7).split('-').map(Number);

  const periods: string[] = [];
  let year = startYear;
  let month = startMonth;

  while (year < endYear || (year === endYear && month <= endMonth)) {
    periods.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }

  return periods;
}

function buildMostActive(
  entries: Array<{ date: string }>,
  granularity: 'month' | 'day'
): MostActive | null {
  if (entries.length === 0) return null;

  const counts = new Map<string, number>();
  for (const { date } of entries) {
    const key = granularity === 'month' ? date.slice(0, 7) : date;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  let bestValue = '';
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount || (count === bestCount && (bestValue === '' || value < bestValue))) {
      bestValue = value;
      bestCount = count;
    }
  }

  return { granularity, value: bestValue, count: bestCount };
}

function buildByMediaType(
  entries: Array<{ item: ReportMedia }>,
  filter: ReportMediaType | null
): MediaTypeBreakdownItem[] {
  const groups = new Map<string, number[]>();

  if (filter) {
    groups.set(filter, []);
  }

  for (const { item } of entries) {
    const type = String(item.mediaType).toLowerCase();
    const scores = groups.get(type) ?? [];
    scores.push(Number(item.score));
    groups.set(type, scores);
  }

  return [...groups.entries()]
    .map(([mediaType, scores]) => ({
      mediaType,
      count: scores.length,
      averageScore: averageScoreOf(scores)
    }))
    .sort((a, b) => b.count - a.count || a.mediaType.localeCompare(b.mediaType));
}
