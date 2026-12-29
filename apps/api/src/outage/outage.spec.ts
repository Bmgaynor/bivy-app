import { readFileSync } from "node:fs";
import path from "node:path";
import { isPlainAscii } from "@bivy-app/sms-format";
import { describe, expect, it, vi } from "vitest";

vi.mock("../log", () => ({
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { createOutageReporter } from "./index";
import {
  formatOutageReport,
  OUTAGE_CHAR_BUDGET,
  type OutageFacts,
} from "./report";
import {
  LIFTS_URL,
  NWAC_AVALANCHE_URL,
  NWAC_WEATHER_URL,
  PUD_URL,
  parseAvalanche,
  parseLifts,
  parseNwacWeather,
  parseOutages,
  parseResortSnow,
  parseRoad,
  ROAD_URL,
  SNOW_URL,
} from "./sources";

const nwacHtml = readFileSync(
  path.join(__dirname, "../../fixtures/nwac-weather.html"),
  "utf8",
);
const nwacAfternoonHtml = readFileSync(
  path.join(__dirname, "../../fixtures/nwac-weather-afternoon.html"),
  "utf8",
);
const here = ["Stevens Pass", "Merritt"];

const pud = (...rows: Record<string, unknown>[]) => ({
  features: rows.map((attributes) => ({ attributes })),
});
const stevensOut = {
  CommunityName: "Stevens Pass",
  StartTimeFormatted: "12/20/2026 1:10 PM",
  EndTimeFormatted: "12/21/2026 6:00 PM",
  AffectedCustomers: 1250,
  Cause: "Tree in line",
};
const lift = (Status: unknown, OpenTime = "09:00", CloseTime = "16:00") => ({
  Name: 'Kehr\'s {"fast"}',
  Status,
  OpenTime,
  CloseTime,
});
const liftsPage = (lifts: unknown[]) =>
  `<script>FR.TerrainStatusFeed = ${JSON.stringify({ Lifts: lifts })};</script>`;
const inches = (Inches: string) => ({ Inches });
const snowPage = `<script>FR.snowReportData = ${JSON.stringify({
  TwentyFourHourSnowfall: inches("3"),
  FortyEightHourSnowfall: inches("16"),
  BaseDepth: inches("82"),
})}; FR.forecasts = [];</script>`;
// As WSDOT returned it on 2026-12-28
const road = pud({
  PassName: "Stevens Pass US 2",
  RoadCondition: "Bare and wet with frost and ice in places. ",
  TravelDirection1: "Eastbound",
  PublicMessage1: "No restrictions",
  TravelDirection2: "Westbound",
  PublicMessage2: "No restrictions",
});
// As avalanche.org returned it on 2026-12-28
const avalanche = {
  expires_time: "2026-12-29T02:00:00+00:00",
  danger: [
    { lower: 2, upper: 3, middle: 2, valid_day: "current" },
    { lower: 1, upper: 3, middle: 2, valid_day: "tomorrow" },
  ],
};
const now = new Date("2026-12-28T19:00:00Z");

const facts: OutageFacts = {
  outages: parseOutages(pud(stevensOut)),
  lifts: parseLifts(liftsPage([lift("Open"), lift("Closed")])),
  resortSnow: parseResortSnow(snowPage),
  road: parseRoad(road),
  nwacWeather: parseNwacWeather(nwacHtml),
  avalanche: parseAvalanche(avalanche, now),
};
const report = (overrides: Partial<OutageFacts> = {}) =>
  formatOutageReport({ ...facts, ...overrides }, here);

describe("sources", () => {
  it("throws on an ArcGIS error body instead of reading it as no outages", () => {
    expect(() => parseOutages({ error: { code: 400 } })).toThrow();
    expect(parseOutages(pud())).toEqual([]);
  });

  it("throws when an outage row has lost its community field", () => {
    expect(() => parseOutages(pud({ Community: "Plain" }))).toThrow();
  });

  it("reads lift statuses as words or numbers, using the last assignment", () => {
    const words = ["Open", "OnHold", "Scheduled", "Closed"].map((s) => lift(s));
    const numbers = [1, 2, 3, 0].map((s) => lift(s));
    const counts = { open: 1, hold: 1, scheduled: 1, closed: 1 };
    expect(parseLifts(liftsPage(words)).counts).toEqual(counts);
    expect(parseLifts(liftsPage(numbers)).counts).toEqual(counts);
    expect(
      parseLifts(liftsPage([lift(0)]) + liftsPage([lift("Open")])).counts.open,
    ).toBe(1);
  });

  it("throws on a page without lifts or with an unknown status", () => {
    expect(() => parseLifts("<html>waiting room</html>")).toThrow();
    expect(() => parseLifts(liftsPage([]))).toThrow();
    expect(() => parseLifts(liftsPage([lift("Melted")]))).toThrow();
  });

  it("throws on missing snow totals instead of reporting zero", () => {
    expect(() => parseResortSnow("FR.snowReportData = {};")).toThrow();
  });

  it("reads the Stevens Pass rows of the NWAC forecast", () => {
    expect(facts.nwacWeather).toEqual({
      periods: [
        { period: "day", snow: "0" },
        { period: "night", snow: "T-1" },
      ],
      snowLevel: "2000ft",
      issued: "Dec 28 7AM",
    });
  });

  it("reads tonight and tomorrow from the wide table, never the precipitation or total", () => {
    const tomorrow = nwacAfternoonHtml.replace(
      '<td>0.03"</td><td>T–1"</td>',
      '<td>0.9"</td><td>8–12"</td>',
    );
    expect(parseNwacWeather(tomorrow)).toEqual({
      periods: [
        { period: "night", snow: "T-1" },
        { period: "day", snow: "8-12" },
      ],
      snowLevel: "2000ft",
      issued: "Dec 28 2PM",
    });
  });

  it("falls back to the phone-sized NWAC table when the wide one changes", () => {
    const changed = nwacAfternoonHtml.replace("48 hrs", "Two days");
    expect(parseNwacWeather(changed).periods).toEqual([
      { period: "night", snow: "T-1" },
    ]);
  });

  it("throws when the NWAC columns aren't the ones it knows", () => {
    expect(() =>
      parseNwacWeather(nwacHtml.replace('<th colspan="2">Night</th>', "")),
    ).toThrow();
  });

  it("marks an expired avalanche forecast", () => {
    expect(facts.avalanche?.expired).toBe(false);
    const later = new Date("2026-12-30T00:00:00Z");
    expect(parseAvalanche(avalanche, later).expired).toBe(true);
    expect(() => parseAvalanche({ danger: [] }, now)).toThrow();
  });
});

describe("formatOutageReport", () => {
  it("puts the outage and restore time first", () => {
    expect(report().split("\n")).toEqual([
      "POWER: Stevens Pass 1250 out since 12/20/2026 1:10 PM. Est restore: 12/21/2026 6:00 PM. Cause: Tree in line.",
      "MTN: OPEN, 1/2 lifts. New snow 3in/24h, 16in/48h, base 82in",
      "US2: No restrictions. Bare and wet with frost and ice in places.",
      "NWAC: (Dec 28 7AM) snow day 0, night T-1in, snow lvl 2000ft. avy 3 Considerable (up 3/mid 2/low 2)",
    ]);
  });

  it("says an unlisted outage may still be real", () => {
    const text = report({
      outages: parseOutages(
        pud({ ...stevensOut, CommunityName: "Manson", AffectedCustomers: 40 }),
      ),
    });
    expect(text).toContain("none listed for Stevens Pass/Merritt");
    expect(text).toContain("40 out elsewhere");
    expect(text).toContain("877-783-8123");
  });

  it("never turns a failed source into good news", () => {
    const text = formatOutageReport(
      {
        outages: null,
        lifts: null,
        resortSnow: null,
        road: null,
        nwacWeather: null,
        avalanche: null,
      },
      here,
    );
    expect(text.match(/unavailable/g)).toHaveLength(5);
    expect(text).toContain("877-783-8123");
    expect(text).not.toContain("none listed");
  });

  it.each([
    [["OnHold", "Closed"], "ON HOLD, 1 lifts, 0 open"],
    [["Scheduled", "Closed"], "1 lifts scheduled (posted hrs 09:00-16:00)"],
    [["Closed"], "no lifts open now (posted hrs 09:00-16:00)"],
  ])("describes lifts %j", (statuses, expected) => {
    const lifts = parseLifts(liftsPage(statuses.map((s) => lift(s))));
    expect(report({ lifts })).toContain(expected);
  });

  it("fits the budget in ASCII with every line long, keeping the avalanche rating", () => {
    const long = "Closed due to avalanche control and downed trees – ".repeat(
      9,
    );
    const text = report({
      outages: Array.from({ length: 9 }, () => ({
        community: `Stevens Pass ${long}`,
        customers: 1250,
        start: "12/20/2026 11:10 PM",
        restore: "12/21/2026 11:00 PM",
        cause: long,
      })),
      road: { condition: long, eastbound: long, westbound: `x${long}` },
    });
    expect(text.length).toBeLessThanOrEqual(OUTAGE_CHAR_BUDGET);
    expect(isPlainAscii(text)).toBe(true);
    expect(text).toContain("avy 3 Considerable");
  });
});

describe("createOutageReporter", () => {
  const bodies: Record<string, () => Response> = {
    [PUD_URL]: () => Response.json(pud(stevensOut)),
    [LIFTS_URL]: () => new Response(liftsPage([lift("Open")])),
    [SNOW_URL]: () => new Response(snowPage),
    [ROAD_URL]: () => Response.json(road),
    [NWAC_WEATHER_URL]: () => new Response(nwacHtml),
    [NWAC_AVALANCHE_URL]: () => Response.json(avalanche),
  };

  it("combines all six sources", async () => {
    const fetchImpl = vi.fn(async (url) => bodies[String(url)]());
    const text = await createOutageReporter(here, fetchImpl as typeof fetch)();
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(text).not.toContain("unavailable");
  });

  it("still reports the rest when sources are down", async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (url === PUD_URL) throw new Error("timeout");
      if (url === LIFTS_URL) return new Response("busy", { status: 503 });
      return bodies[String(url)]();
    });
    const text = await createOutageReporter(here, fetchImpl as typeof fetch)();
    expect(text).toContain("PUD data unavailable");
    expect(text).toContain("lift status unavailable. New snow 3in/24h");
    expect(text).toContain("US2: No restrictions");
  });
});
