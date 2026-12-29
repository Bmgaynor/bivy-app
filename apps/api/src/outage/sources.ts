// Where the OUTAGE report gets its facts. Each source is a pure parser, tested
// against saved data, plus a thin fetch in index.ts.

export const PUD_URL =
  "https://services1.arcgis.com/3ymEnGydxeYILJzI/arcgis/rest/services/Outages_view/FeatureServer/1/query?f=json&resultRecordCount=100&where=1%3D1&outFields=*&returnGeometry=false";
export const LIFTS_URL =
  "https://www.stevenspass.com/the-mountain/mountain-conditions/lift-and-terrain-status.aspx";
export const SNOW_URL =
  "https://www.stevenspass.com/the-mountain/mountain-conditions/weather-report.aspx";
export const ROAD_URL =
  "https://data.wsdot.wa.gov/arcgis/rest/services/TravelInformation/TravelInfoMtPassReports/FeatureServer/0/query?where=PassName%20LIKE%20%27Stevens%25%27&outFields=*&returnGeometry=false&f=json";
export const NWAC_WEATHER_URL = "https://nwac.us/weather/forecast";
export const NWAC_AVALANCHE_URL =
  "https://api.avalanche.org/v2/public/product?type=forecast&center_id=NWAC&zone_id=3024";

export class SourceParseError extends Error {}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";

/** Rows of an ArcGIS query. ArcGIS reports errors in the body with a 200. */
function arcgisRows(raw: unknown): Json[] {
  if (!isObject(raw) || !Array.isArray(raw.features)) {
    throw new SourceParseError("Unexpected ArcGIS response");
  }
  return raw.features.map((f) => {
    if (!isObject(f) || !isObject(f.attributes)) {
      throw new SourceParseError("ArcGIS feature without attributes");
    }
    return f.attributes;
  });
}

// ---------- Chelan County PUD ----------

export interface Outage {
  community: string;
  customers: number;
  start: string;
  restore: string;
  cause: string;
}

/** The same fields the PUD's own outage table page shows. */
export function parseOutages(raw: unknown): Outage[] {
  return arcgisRows(raw).map((a) => {
    const community = text(a.CommunityName);
    if (!community) throw new SourceParseError("Outage without a community");
    return {
      community,
      customers: Number(a.AffectedCustomers) || 0,
      start: text(a.StartTimeFormatted),
      restore: text(a.EndTimeFormatted),
      cause: text(a.Cause),
    };
  });
}

// ---------- Stevens Pass resort ----------

export type LiftStatus = "closed" | "open" | "hold" | "scheduled";

export interface Lifts {
  counts: Record<LiftStatus, number>;
  total: number;
  /** Earliest and latest posted times, "09:00" style; shown even when closed. */
  opens?: string;
  closes?: string;
}

/**
 * Reads `name = {...}` out of a page's inline script. The value is JSON, so it's
 * parsed and never executed. The page may assign it more than once; the last wins.
 */
export function extractAssignment(html: string, name: string): unknown {
  const pattern = new RegExp(
    `${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(?=[{[])`,
    "g",
  );
  const match = [...html.matchAll(pattern)].at(-1);
  if (!match) throw new SourceParseError(`${name} not found`);
  const start = match.index + match[0].length;
  let depth = 0;
  let quoted = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) {
      return JSON.parse(html.slice(start, i + 1));
    }
  }
  throw new SourceParseError(`${name} is cut off`);
}

// The page has used both numbers and words for the same field.
const NUMERIC_STATUS: LiftStatus[] = ["closed", "open", "hold", "scheduled"];
const WORD_STATUS: Record<string, LiftStatus> = {
  closed: "closed",
  open: "open",
  onhold: "hold",
  hold: "hold",
  scheduled: "scheduled",
};

export function parseLifts(html: string): Lifts {
  const feed = extractAssignment(html, "FR.TerrainStatusFeed");
  if (!isObject(feed) || !Array.isArray(feed.Lifts) || !feed.Lifts.length) {
    throw new SourceParseError("No lifts in the terrain feed");
  }
  const counts = { closed: 0, open: 0, hold: 0, scheduled: 0 };
  const opens: string[] = [];
  const closes: string[] = [];
  for (const lift of feed.Lifts as Json[]) {
    const status =
      typeof lift.Status === "number"
        ? NUMERIC_STATUS[lift.Status]
        : WORD_STATUS[text(lift.Status).toLowerCase().replace(/\s/g, "")];
    if (!status) throw new SourceParseError("Unknown lift status");
    counts[status]++;
    if (/^\d\d:\d\d/.test(text(lift.OpenTime))) opens.push(text(lift.OpenTime));
    if (/^\d\d:\d\d/.test(text(lift.CloseTime)))
      closes.push(text(lift.CloseTime));
  }
  return {
    counts,
    total: feed.Lifts.length,
    opens: opens.sort()[0]?.slice(0, 5),
    closes: closes.sort().at(-1)?.slice(0, 5),
  };
}

export interface ResortSnow {
  last24h: string;
  last48h: string;
  base: string;
}

export function parseResortSnow(html: string): ResortSnow {
  const report = extractAssignment(html, "FR.snowReportData");
  const inches = (key: string): string => {
    const entry = isObject(report) ? report[key] : undefined;
    const value = isObject(entry) ? String(entry.Inches ?? "").trim() : "";
    if (!/^\d+(\.\d+)?$/.test(value)) {
      throw new SourceParseError(`No ${key} in the snow report`);
    }
    return value;
  };
  return {
    last24h: inches("TwentyFourHourSnowfall"),
    last48h: inches("FortyEightHourSnowfall"),
    base: inches("BaseDepth"),
  };
}

// ---------- WSDOT, US 2 at Stevens Pass ----------

export interface Road {
  condition: string;
  eastbound: string;
  westbound: string;
}

export function parseRoad(raw: unknown): Road {
  const [row] = arcgisRows(raw);
  if (!row) throw new SourceParseError("No Stevens Pass road report");
  const messages: Record<string, string> = {};
  for (const n of [1, 2]) {
    messages[text(row[`TravelDirection${n}`]).toLowerCase()] = text(
      row[`PublicMessage${n}`],
    );
  }
  const road = {
    condition: text(row.RoadCondition),
    eastbound: messages.eastbound ?? "",
    westbound: messages.westbound ?? "",
  };
  if (!road.condition && !road.eastbound && !road.westbound) {
    throw new SourceParseError("Empty Stevens Pass road report");
  }
  return road;
}

// ---------- NWAC ----------

export interface SnowForecast {
  /** e.g. [{ period: "day", snow: "0" }, { period: "night", snow: "T-1" }] */
  periods: { period: string; snow: string }[];
  /** e.g. "2000ft"; the first snow level in the forecast, if there is one. */
  snowLevel?: string;
  issued?: string;
}

const stripTags = (html: string): string =>
  html
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:quot|#34|#x22|Prime|#8243);/gi, '"')
    .replace(/&(?:apos|#39|#x27|prime|#8242);/gi, "'")
    .replace(/&(?:ndash|#8211|#x2013);/gi, "-")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const cellsOf = (row: string): string[] =>
  [...row.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) =>
    stripTags(m[2]),
  );

/** The next two periods: today and tonight, or tonight and tomorrow. */
const NWAC_PERIODS = 2;

/**
 * NWAC's mountain weather page. The forecast isn't in their public API, so this
 * reads the Stevens Pass rows of the server-rendered tables. The newest forecast
 * comes first, and each one is drawn twice: a wide table (zone and station
 * cells, every period, then a total) and a phone-sized one (station cell only).
 * Either works. Anything that doesn't look exactly as expected throws: a missing
 * line beats a wrong one.
 */
export function parseNwacWeather(html: string): SnowForecast {
  const tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((t) =>
    [...t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) => cellsOf(r[0])),
  );

  let periods: SnowForecast["periods"] | undefined;
  let snowLevel: string | undefined;
  for (const rows of tables) {
    // Wide tables name the zone and then the station, so the name can repeat.
    // It's also a heading row of its own, with no values.
    const values = rows
      .filter((c) => c[0] === "Stevens Pass")
      .map((c) => c.filter((v) => v && v !== "Stevens Pass"))
      .find((c) => c.length > 0);
    if (!values) continue;
    const header = rows.flat().join(" ");

    if (!periods && /snow\s*@\s*5000/i.test(header)) {
      const isPeriod = (c: string) => /^(day|night)$/i.test(c);
      const heading = rows.find((r) => r.some(isPeriod)) ?? [];
      const names = heading.filter(isPeriod);
      const hasTotal = heading.some((c) => /^\d+ ?hrs$/i.test(c));
      // Columns alternate: precipitation, snow, precipitation, snow
      const snow = values.filter((_, i) => i % 2 === 1);
      const valid = snow.every((s) => /^(T|[\d.]+)([-+][\d.]*)?"?\+?$/.test(s));
      const columns = names.length + (hasTotal ? 1 : 0);
      if (names.length > 0 && values.length === columns * 2 && valid) {
        periods = names.slice(0, NWAC_PERIODS).map((name, i) => ({
          period: name.toLowerCase(),
          snow: snow[i].replace(/"/g, ""),
        }));
      }
    }
    if (!snowLevel) {
      const level = values
        .map((v) => /^([\d,]+)' ?snow level/i.exec(v)?.[1])
        .find(Boolean);
      if (level) snowLevel = `${level.replace(",", "")}ft`;
    }
  }
  if (!periods) throw new SourceParseError("No NWAC snow row for Stevens Pass");

  const issued =
    /Issued\W+\w+, (\w{3})\w* (\d{1,2}), \d{4}\W+(\d{1,2}):\d\d ?([AP]M)/i.exec(
      stripTags(html),
    );
  return {
    periods,
    snowLevel,
    issued: issued
      ? `${issued[1]} ${issued[2]} ${issued[3]}${issued[4]}`
      : undefined,
  };
}

export interface Avalanche {
  upper: number;
  middle: number;
  lower: number;
  expired: boolean;
}

export function parseAvalanche(raw: unknown, now: Date): Avalanche {
  const today =
    isObject(raw) && Array.isArray(raw.danger)
      ? (raw.danger as Json[]).find((d) => d.valid_day === "current")
      : undefined;
  const rating = (v: unknown): number => {
    if (typeof v === "number" && v >= 1 && v <= 5) return v;
    throw new SourceParseError("No avalanche danger rating");
  };
  if (!isObject(raw) || !today) {
    throw new SourceParseError("No current avalanche danger");
  }
  return {
    upper: rating(today.upper),
    middle: rating(today.middle),
    lower: rating(today.lower),
    expired: !(Date.parse(text(raw.expires_time)) > now.getTime()),
  };
}
