import { log } from "../log";
import { formatOutageReport } from "./report";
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

// All sources are fetched at once, so this bounds the whole report and leaves
// room to send the reply inside the messaging service's webhook timeout.
const SOURCE_TIMEOUT_MS = 6000;
const USER_AGENT = "Bivy/1.0 (+https://bradgaynor.com/bivy-app/index.html)";

/**
 * Builds the reply to an OUTAGE text: power, resort, highway and NWAC for
 * Stevens Pass. Facts are formatted directly, without Claude, so there's one
 * less thing to fail. A source that fails is named as unavailable in the reply.
 */
export function createOutageReporter(
  communities: string[],
  fetchImpl: typeof fetch = fetch,
): () => Promise<string> {
  async function read<T>(
    source: string,
    url: string,
    parse: (res: Response) => Promise<T>,
  ): Promise<T | null> {
    try {
      const res = await fetchImpl(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await parse(res);
    } catch (err) {
      log.warn("outage source failed", { source, err });
      return null;
    }
  }

  return async () => {
    const [outages, lifts, resortSnow, road, nwacWeather, avalanche] =
      await Promise.all([
        read("pud", PUD_URL, async (r) => parseOutages(await r.json())),
        read("lifts", LIFTS_URL, async (r) => parseLifts(await r.text())),
        read("snow", SNOW_URL, async (r) => parseResortSnow(await r.text())),
        read("road", ROAD_URL, async (r) => parseRoad(await r.json())),
        read("nwac-weather", NWAC_WEATHER_URL, async (r) =>
          parseNwacWeather(await r.text()),
        ),
        read("nwac-avalanche", NWAC_AVALANCHE_URL, async (r) =>
          parseAvalanche(await r.json(), new Date()),
        ),
      ]);
    return formatOutageReport(
      { outages, lifts, resortSnow, road, nwacWeather, avalanche },
      communities,
    );
  };
}
