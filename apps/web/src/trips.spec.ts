import {
  formatMessage,
  isPlainAscii,
  parseMessage,
} from "@bivy-app/sms-format";
import { describe, expect, it } from "vitest";
import {
  addTripContext,
  draftFromTrip,
  EMPTY_DRAFT,
  parseTripDraft,
  sortTrips,
  type Trip,
  type TripDraft,
  tripAsText,
  tripContext,
} from "./trips";

const draft: TripDraft = {
  name: " North ridge ",
  activity: "ski",
  start: "47.6, -121.8",
  end: "47.65 -121.75",
  lowFt: "5,000",
  highFt: "8000",
  startDate: "2027-01-15",
  endDate: "2027-01-17",
  notes: "Skin the east side.\nCamp at the lake.",
};

const trip: Trip = {
  id: "t1",
  name: "North ridge",
  activity: "ski",
  start: { lat: 47.6, lon: -121.8 },
  end: { lat: 47.65, lon: -121.75 },
  lowFt: 5000,
  highFt: 8000,
  startDate: "2027-01-15",
  endDate: "2027-01-17",
  notes: "Skin the east side.\nCamp at the lake.",
};

const errorsFor = (overrides: Partial<TripDraft>) => {
  const result = parseTripDraft({ ...draft, ...overrides }, "t1");
  return "errors" in result ? Object.keys(result.errors) : [];
};

describe("parseTripDraft", () => {
  it("reads a full form, and an edit starts from the same trip", () => {
    expect(parseTripDraft(draft, "t1")).toEqual({ trip });
    expect(parseTripDraft(draftFromTrip(trip), "t1")).toEqual({ trip });
  });

  it("needs only a name and a start", () => {
    const minimal = { ...EMPTY_DRAFT, name: "Day hike", start: "47,-121" };
    expect(parseTripDraft(minimal, "t2")).toMatchObject({
      trip: { end: null, lowFt: null, highFt: null, startDate: "" },
    });
    expect(parseTripDraft(EMPTY_DRAFT, "t2")).toEqual({
      errors: { name: expect.any(String), start: expect.any(String) },
    });
  });

  it("uses a single elevation for both ends of the band", () => {
    expect(parseTripDraft({ ...draft, lowFt: "" }, "t1")).toMatchObject({
      trip: { lowFt: 8000, highFt: 8000 },
    });
  });

  it.each([
    ["end", { end: "somewhere" }],
    ["lowFt", { lowFt: "high up" }],
    ["highFt", { highFt: "80000" }],
    ["highFt", { lowFt: "9000" }],
    ["endDate", { endDate: "2027-01-01" }],
  ])("points at %s for %j", (field, overrides) => {
    expect(errorsFor(overrides)).toEqual([field]);
  });
});

describe("tripContext", () => {
  it.each([
    [5000, 8000, "ski 5-8k"],
    [5480, 10_250, "ski 5.5-10.3k"],
    [8000, 8000, "ski 8k"],
    [800, 2000, "ski 0.8-2k"],
    [null, null, "ski"],
  ])("shortens %s to %s ft", (lowFt, highFt, expected) => {
    expect(tripContext({ ...trip, lowFt, highFt })).toBe(expected);
  });
});

describe("addTripContext", () => {
  it("goes after the pipe, where the server can parse it", () => {
    const text = formatMessage(47.6, -121.8, addTripContext(trip, "wind?"));
    expect(text).toBe("47.6,-121.8 | ski 5-8k: wind?");
    expect(isPlainAscii(text)).toBe(true);
    expect(parseMessage(text)?.question).toBe("ski 5-8k: wind?");
  });

  it("adds nothing without a trip, without a question, or twice", () => {
    expect(addTripContext(null, " wind? ")).toBe("wind?");
    expect(addTripContext(trip, "  ")).toBe("");
    expect(addTripContext(trip, "ski 5-8k: wind?")).toBe("ski 5-8k: wind?");
  });
});

describe("tripAsText", () => {
  it("has everything in the trip", () => {
    expect(tripAsText(trip)).toBe(
      [
        "North ridge",
        "Ski tour, 5000-8000 ft, Jan 15, 2027 to Jan 17, 2027",
        "Start: 47.6, -121.8",
        "End: 47.65, -121.75",
        "Route: Skin the east side.",
        "Camp at the lake.",
      ].join("\n"),
    );
  });

  it("skips what isn't filled in", () => {
    const bare = {
      ...trip,
      end: null,
      lowFt: null,
      highFt: null,
      startDate: "",
      endDate: "",
      notes: "",
    };
    expect(tripAsText(bare)).toBe("North ridge\nSki tour\nStart: 47.6, -121.8");
  });
});

describe("sortTrips", () => {
  it("puts the newest first and undated trips last", () => {
    const dated = (id: string, startDate: string) => ({
      ...trip,
      id,
      startDate,
    });
    const sorted = sortTrips([
      dated("old", "2026-01-01"),
      dated("none", ""),
      dated("new", "2027-01-01"),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(["new", "old", "none"]);
  });
});
