// Pure helpers for trips: no React, no storage (see trip-store.ts).
import { type Coords, parseCoordInput } from "./compose";

export const ACTIVITIES = [
  { value: "ski", label: "Ski tour" },
  { value: "climb", label: "Climb" },
  { value: "hike", label: "Hike" },
] as const;

export type Activity = (typeof ACTIVITIES)[number]["value"];

export interface Trip {
  id: string;
  name: string;
  activity: Activity;
  start: Coords;
  end: Coords | null;
  /** Feet. With only one elevation, both are the same. */
  lowFt: number | null;
  highFt: number | null;
  /** "2027-01-15", or "" when not set. */
  startDate: string;
  endDate: string;
  notes: string;
}

/** The trip form's fields, as typed. */
export interface TripDraft {
  name: string;
  activity: Activity;
  start: string;
  end: string;
  lowFt: string;
  highFt: string;
  startDate: string;
  endDate: string;
  notes: string;
}

export type TripErrors = Partial<Record<keyof TripDraft, string>>;

export const EMPTY_DRAFT: TripDraft = {
  name: "",
  activity: "ski",
  start: "",
  end: "",
  lowFt: "",
  highFt: "",
  startDate: "",
  endDate: "",
  notes: "",
};

/** As shown in, and accepted by, the composer's coordinates field. */
export function coordsText({ lat, lon }: Coords): string {
  return `${lat}, ${lon}`;
}

export function draftFromTrip(trip: Trip): TripDraft {
  return {
    name: trip.name,
    activity: trip.activity,
    start: coordsText(trip.start),
    end: trip.end ? coordsText(trip.end) : "",
    lowFt: trip.lowFt === null ? "" : String(trip.lowFt),
    highFt: trip.highFt === null ? "" : String(trip.highFt),
    startDate: trip.startDate,
    endDate: trip.endDate,
    notes: trip.notes,
  };
}

const COORDS_ERROR = "Use decimal degrees, latitude first: 47.6, -121.8";
const MAX_FT = 30_000;

/** Feet from "8000" or "8,000"; null when blank, NaN when it isn't a height. */
function parseFeet(input: string): number | null {
  const text = input.replace(/[,\s]/g, "");
  if (!text) return null;
  const feet = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  return feet <= MAX_FT ? feet : Number.NaN;
}

/** Checks the form. Returns the trip, or what to fix, keyed by field. */
export function parseTripDraft(
  draft: TripDraft,
  id: string,
): { trip: Trip } | { errors: TripErrors } {
  const errors: TripErrors = {};

  const name = draft.name.trim();
  if (!name) errors.name = "Give the trip a name.";

  const start = parseCoordInput(draft.start);
  if (!start) errors.start = COORDS_ERROR;
  const end = parseCoordInput(draft.end);
  if (draft.end.trim() && !end) errors.end = COORDS_ERROR;

  const low = parseFeet(draft.lowFt);
  const high = parseFeet(draft.highFt);
  if (Number.isNaN(low)) errors.lowFt = "Use feet, like 5000.";
  if (Number.isNaN(high)) errors.highFt = "Use feet, like 8000.";
  if (low !== null && high !== null && low > high) {
    errors.highFt = "The high point is below the low point.";
  }

  if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) {
    errors.endDate = "The trip ends before it starts.";
  }

  if (!start || Object.keys(errors).length > 0) return { errors };
  return {
    trip: {
      id,
      name,
      activity: draft.activity,
      start,
      end,
      lowFt: low ?? high,
      highFt: high ?? low,
      startDate: draft.startDate,
      endDate: draft.endDate,
      notes: draft.notes.trim(),
    },
  };
}

/** Newest first, undated last. */
export function sortTrips(trips: Trip[]): Trip[] {
  return [...trips].sort(
    (a, b) =>
      b.startDate.localeCompare(a.startDate) || a.name.localeCompare(b.name),
  );
}

const inThousands = (feet: number) => String(Math.round(feet / 100) / 10);

/**
 * The trip in as few characters as possible, since it's sent over satellite
 * with every question: "ski 5-8k", "climb 10.5k", or just "hike".
 */
export function tripContext(trip: Trip): string {
  const { activity, lowFt, highFt } = trip;
  if (lowFt === null || highFt === null) return activity;
  const low = inThousands(lowFt);
  const high = inThousands(highFt);
  return `${activity} ${low === high ? high : `${low}-${high}`}k`;
}

/**
 * Puts the trip in front of the question. It goes after the pipe because the
 * server accepts nothing else before it (see libs/sms-format).
 */
export function addTripContext(trip: Trip | null, question: string): string {
  const text = question.trim();
  if (!trip || !text) return text;
  const prefix = `${tripContext(trip)}:`;
  return text.startsWith(prefix) ? text : `${prefix} ${text}`;
}

function elevationText({ lowFt, highFt }: Trip): string {
  if (lowFt === null || highFt === null) return "";
  return lowFt === highFt ? `${highFt} ft` : `${lowFt}-${highFt} ft`;
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "2027-01-15" as "Jan 15, 2027". Not via Date, which could shift the day. */
function dateText(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

function datesText({ startDate, endDate }: Trip): string {
  const days = [...new Set([startDate, endDate])].filter(Boolean);
  return days.map(dateText).join(" to ");
}

export function activityLabel(trip: Trip): string {
  return ACTIVITIES.find((a) => a.value === trip.activity)?.label ?? "";
}

/** One line under the trip picker. */
export function tripSummary(trip: Trip): string {
  return [activityLabel(trip), elevationText(trip), datesText(trip)]
    .filter(Boolean)
    .join(", ");
}

/** The whole trip as plain text, to paste into Notes or send to someone. */
export function tripAsText(trip: Trip): string {
  return [
    trip.name,
    tripSummary(trip),
    `Start: ${coordsText(trip.start)}`,
    trip.end && `End: ${coordsText(trip.end)}`,
    trip.notes && `Route: ${trip.notes}`,
  ]
    .filter(Boolean)
    .join("\n");
}
