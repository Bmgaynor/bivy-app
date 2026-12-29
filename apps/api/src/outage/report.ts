import { toAscii } from "@bivy-app/sms-format";
import { truncateToBudget } from "../sms";
import type {
  Avalanche,
  Lifts,
  Outage,
  ResortSnow,
  Road,
  SnowForecast,
} from "./sources";

/** Three joined SMS segments (153 characters each once they're joined). */
export const OUTAGE_CHAR_BUDGET = 459;

export const PUD_PHONE = "877-783-8123";

/** A null source couldn't be read. It's reported as such, never as "all clear". */
export interface OutageFacts {
  outages: Outage[] | null;
  lifts: Lifts | null;
  resortSnow: ResortSnow | null;
  road: Road | null;
  nwacWeather: SnowForecast | null;
  avalanche: Avalanche | null;
}

const clip = (s: string, max: number) => truncateToBudget(s, max);

function powerLine(outages: Outage[] | null, communities: string[]): string {
  if (!outages) return `POWER: PUD data unavailable. Call ${PUD_PHONE}`;

  const names = communities.map((c) => c.toLowerCase());
  const nearby = outages.filter((o) =>
    names.some((n) => o.community.toLowerCase().includes(n)),
  );
  const total = (list: Outage[]) => list.reduce((n, o) => n + o.customers, 0);

  if (nearby.length === 0) {
    const elsewhere = total(outages);
    const rest = elsewhere ? ` ${elsewhere} out elsewhere in county.` : "";
    // The PUD only lists outages of 10 or more customers
    return `POWER: none listed for ${communities.join("/")}.${rest} Small outages aren't listed, report: ${PUD_PHONE}`;
  }

  const [worst] = [...nearby].sort((a, b) => b.customers - a.customers);
  const parts = [
    `POWER: ${clip(worst.community, 40)} ${worst.customers} out`,
    worst.start && `since ${clip(worst.start, 22)}`,
  ].filter(Boolean);
  const cause = worst.cause ? ` Cause: ${clip(worst.cause, 30)}.` : "";
  const more =
    nearby.length > 1
      ? ` +${nearby.length - 1} more nearby (${total(nearby)} total).`
      : "";
  return `${parts.join(" ")}. Est restore: ${clip(worst.restore, 22) || "not given"}.${cause}${more}`;
}

function resortLine(lifts: Lifts | null, snow: ResortSnow | null): string {
  let status = "lift status unavailable";
  if (lifts) {
    const { open, hold, scheduled } = lifts.counts;
    const hours =
      lifts.opens && lifts.closes
        ? ` (posted hrs ${lifts.opens}-${lifts.closes})`
        : "";
    if (open) {
      status = `OPEN, ${open}/${lifts.total} lifts`;
      if (hold) status += `, ${hold} on hold`;
    } else if (hold) status = `ON HOLD, ${hold} lifts, 0 open`;
    else if (scheduled) status = `${scheduled} lifts scheduled${hours}`;
    else status = `no lifts open now${hours}`;
  }
  const amounts = snow
    ? `. New snow ${snow.last24h}in/24h, ${snow.last48h}in/48h, base ${snow.base}in`
    : "";
  return `MTN: ${status}${amounts}`;
}

function roadLine(road: Road | null): string {
  if (!road) return "US2: report unavailable";
  // Restrictions first: a closure must survive the length limit
  const { eastbound, westbound } = road;
  const restrictions =
    eastbound === westbound
      ? clip(eastbound, 60)
      : `EB ${clip(eastbound || "n/a", 40)}; WB ${clip(westbound || "n/a", 40)}`;
  return `US2: ${[restrictions, clip(road.condition, 45)].filter(Boolean).join(". ")}`;
}

const DANGER = ["", "Low", "Moderate", "Considerable", "High", "Extreme"];

function nwacLine(
  weather: SnowForecast | null,
  avalanche: Avalanche | null,
): string {
  const snow = weather
    ? `${weather.issued ? `(${weather.issued}) ` : ""}snow ${weather.periods
        .map((p) => `${p.period} ${p.snow}${p.snow === "0" ? "" : "in"}`)
        .join(
          ", ",
        )}${weather.snowLevel ? `, snow lvl ${weather.snowLevel}` : ""}`
    : "snow forecast unavailable";
  let danger = "avy danger unavailable";
  if (avalanche) {
    const { upper, middle, lower, expired } = avalanche;
    const max = Math.max(upper, middle, lower);
    danger = `avy ${max} ${DANGER[max]} (up ${upper}/mid ${middle}/low ${lower})${expired ? " OLD" : ""}`;
  }
  return `NWAC: ${snow}. ${danger}`;
}

export function formatOutageReport(
  facts: OutageFacts,
  communities: string[],
): string {
  const report = [
    powerLine(facts.outages, communities),
    resortLine(facts.lifts, facts.resortSnow),
    roadLine(facts.road),
    nwacLine(facts.nwacWeather, facts.avalanche),
  ]
    .map((line) => toAscii(line).trim())
    .join("\n");
  return truncateToBudget(report, OUTAGE_CHAR_BUDGET);
}
