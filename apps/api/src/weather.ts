import { log } from "./log";

export interface ForecastPeriod {
  label: string;
  tempF: number;
  windMph: number;
  /** Null when the source gives none, so it isn't passed off as north or 0%. */
  windDirDeg: number | null;
  precipChancePct: number | null;
  shortForecast: string;
}

export interface ForecastSummary {
  fetchedAt: string;
  location: { lat: number; lon: number };
  periods: ForecastPeriod[];
}

export interface WeatherProvider {
  getForecast(lat: number, lon: number): Promise<ForecastSummary>;
}

// A forecast can need both sources, one after the other. Their limits and
// REQUEST_TIMEOUT_MS in claude.ts have to add up to less than the 15 seconds
// Twilio waits for the webhook, with room left to send the reply.
const OPEN_METEO_TIMEOUT_MS = 3000;
/** Covers both NWS requests together. */
const NWS_TIMEOUT_MS = 3500;

// Offsets (hours from the start of the returned series) sampled into periods.
const PERIOD_OFFSETS = [0, 6, 12, 18];

// WMO weather codes (https://open-meteo.com/en/docs), collapsed to short labels.
const WEATHER_CODE_LABELS: Record<number, string> = {
  0: "Clear",
  1: "Mostly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Freezing fog",
  51: "Light drizzle",
  53: "Drizzle",
  55: "Heavy drizzle",
  56: "Freezing drizzle",
  57: "Freezing drizzle",
  61: "Light rain",
  63: "Rain",
  65: "Heavy rain",
  66: "Freezing rain",
  67: "Freezing rain",
  71: "Light snow",
  73: "Snow",
  75: "Heavy snow",
  77: "Snow grains",
  80: "Rain showers",
  81: "Rain showers",
  82: "Heavy rain showers",
  85: "Snow showers",
  86: "Heavy snow showers",
  95: "Thunderstorm",
  96: "Thunderstorm w/ hail",
  99: "Thunderstorm w/ hail",
};

export function describeWeatherCode(code: number): string {
  return WEATHER_CODE_LABELS[code] ?? "Unknown conditions";
}

function hourLabel(isoTime: string): string {
  const hour = Number(isoTime.slice(11, 13));
  if (Number.isNaN(hour)) return isoTime;
  if (hour < 6) return "Overnight";
  if (hour < 12) return "Morning";
  if (hour < 18) return "Afternoon";
  return "Evening";
}

interface OpenMeteoHourly {
  time: string[];
  temperature_2m: number[];
  precipitation_probability: number[];
  wind_speed_10m: number[];
  wind_direction_10m: number[];
  weather_code: number[];
}

interface OpenMeteoResponse {
  latitude: number;
  longitude: number;
  hourly: OpenMeteoHourly;
}

export class WeatherParseError extends Error {}

function isOpenMeteoResponse(raw: unknown): raw is OpenMeteoResponse {
  if (typeof raw !== "object" || raw === null) return false;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.latitude !== "number" ||
    typeof candidate.longitude !== "number"
  ) {
    return false;
  }
  const hourly = candidate.hourly as Record<string, unknown> | undefined;
  if (typeof hourly !== "object" || hourly === null) return false;
  return (
    Array.isArray(hourly.time) &&
    Array.isArray(hourly.temperature_2m) &&
    Array.isArray(hourly.precipitation_probability) &&
    Array.isArray(hourly.wind_speed_10m) &&
    Array.isArray(hourly.wind_direction_10m) &&
    Array.isArray(hourly.weather_code)
  );
}

/**
 * Pure: converts a raw Open-Meteo JSON response into a compact ForecastSummary.
 * `fetchedAt` is injectable so this stays deterministic under test.
 */
export function parseOpenMeteoResponse(
  raw: unknown,
  fetchedAt: string = new Date().toISOString(),
): ForecastSummary {
  if (!isOpenMeteoResponse(raw)) {
    throw new WeatherParseError("Unexpected Open-Meteo response shape");
  }

  const { hourly } = raw;
  const periods: ForecastPeriod[] = PERIOD_OFFSETS.filter(
    (i) => i < hourly.time.length,
  ).map((i) => ({
    label: hourLabel(hourly.time[i]),
    tempF: hourly.temperature_2m[i],
    windMph: hourly.wind_speed_10m[i],
    windDirDeg: hourly.wind_direction_10m[i],
    precipChancePct: hourly.precipitation_probability[i],
    shortForecast: describeWeatherCode(hourly.weather_code[i]),
  }));

  if (periods.length === 0) {
    throw new WeatherParseError("Open-Meteo response contained no hourly data");
  }

  return {
    fetchedAt,
    location: { lat: raw.latitude, lon: raw.longitude },
    periods,
  };
}

function buildOpenMeteoUrl(lat: number, lon: number): string {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    hourly:
      "temperature_2m,precipitation_probability,wind_speed_10m,wind_direction_10m,weather_code",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    forecast_days: "2",
    timezone: "auto",
  });
  return `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
}

export function createOpenMeteoProvider(
  fetchImpl: typeof fetch = fetch,
): WeatherProvider {
  return {
    async getForecast(lat, lon) {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        OPEN_METEO_TIMEOUT_MS,
      );
      try {
        const response = await fetchImpl(buildOpenMeteoUrl(lat, lon), {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new WeatherParseError(
            `Open-Meteo request failed: ${response.status}`,
          );
        }
        const raw = await response.json();
        return parseOpenMeteoResponse(raw);
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

const NWS_ORIGIN = "https://api.weather.gov";

// NWS rejects requests that don't identify the application
const NWS_HEADERS = {
  "User-Agent": "Bivy (bradgaynor.com/bivy-app, bivy@bradgaynor.com)",
  Accept: "application/geo+json",
};

const COMPASS = "N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW".split(
  " ",
);

function compassToDegrees(direction: unknown): number | null {
  const index = COMPASS.indexOf(String(direction));
  return index === -1 ? null : index * 22.5;
}

/** "10 mph" or "5 to 10 mph"; a range counts as its high end. */
function parseNwsWindMph(wind: unknown): number {
  const match = /^(?:\d+ to )?(\d+) mph$/.exec(String(wind));
  if (!match) throw new WeatherParseError(`Unexpected NWS wind speed: ${wind}`);
  return Number(match[1]);
}

interface NwsPeriod {
  startTime: string;
  endTime: string;
  temperature: number;
  temperatureUnit: string;
  probabilityOfPrecipitation?: { value: number | null };
  windSpeed: string;
  windDirection: string;
  shortForecast: string;
}

function nwsProperties(raw: unknown): Record<string, unknown> {
  const properties = (raw as { properties?: unknown } | null)?.properties;
  if (typeof properties !== "object" || properties === null) {
    throw new WeatherParseError("Unexpected NWS response shape");
  }
  return properties as Record<string, unknown>;
}

/** Pure: the hourly forecast URL out of an NWS `/points` response. */
export function parseNwsPoint(raw: unknown): string {
  const url = nwsProperties(raw).forecastHourly;
  if (typeof url !== "string" || !url.startsWith(`${NWS_ORIGIN}/`)) {
    // Open water, for one, has a point but no land forecast
    throw new WeatherParseError("NWS has no hourly forecast for this location");
  }
  return url;
}

/**
 * Pure: converts an NWS hourly forecast into the same ForecastSummary. NWS
 * starts near the current hour and can still list hours already past, so those
 * are dropped and the periods cover the next day from `fetchedAt`.
 */
export function parseNwsHourlyResponse(
  raw: unknown,
  location: { lat: number; lon: number },
  fetchedAt: string = new Date().toISOString(),
): ForecastSummary {
  const { periods: hours } = nwsProperties(raw);
  if (!Array.isArray(hours)) {
    throw new WeatherParseError("Unexpected NWS response shape");
  }
  const upcoming = (hours as NwsPeriod[]).filter(
    (hour) => Date.parse(hour.endTime) > Date.parse(fetchedAt),
  );
  const periods = PERIOD_OFFSETS.filter((i) => i < upcoming.length).map(
    (i): ForecastPeriod => {
      const hour = upcoming[i];
      if (
        typeof hour.temperature !== "number" ||
        hour.temperatureUnit !== "F" ||
        typeof hour.shortForecast !== "string"
      ) {
        throw new WeatherParseError("Unexpected NWS forecast hour");
      }
      return {
        label: hourLabel(hour.startTime),
        tempF: hour.temperature,
        windMph: parseNwsWindMph(hour.windSpeed),
        windDirDeg: compassToDegrees(hour.windDirection),
        precipChancePct: hour.probabilityOfPrecipitation?.value ?? null,
        shortForecast: hour.shortForecast,
      };
    },
  );
  if (periods.length === 0) {
    throw new WeatherParseError("NWS response contained no upcoming hours");
  }
  return { fetchedAt, location, periods };
}

/** US National Weather Service. US land and territories only. */
export function createNwsProvider(
  fetchImpl: typeof fetch = fetch,
): WeatherProvider {
  return {
    async getForecast(lat, lon) {
      const signal = AbortSignal.timeout(NWS_TIMEOUT_MS);
      const getJson = async (url: string) => {
        const response = await fetchImpl(url, { headers: NWS_HEADERS, signal });
        if (!response.ok) {
          const reason =
            response.status === 404
              ? "NWS doesn't cover this location"
              : "NWS request failed";
          throw new WeatherParseError(`${reason}: ${response.status}`);
        }
        return response.json();
      };

      // More than four decimals gets a redirect, which would cost a round trip
      const point = [lat, lon].map((n) => Number(n.toFixed(4))).join(",");
      const hourlyUrl = parseNwsPoint(
        await getJson(`${NWS_ORIGIN}/points/${point}`),
      );
      return parseNwsHourlyResponse(await getJson(hourlyUrl), { lat, lon });
    },
  };
}

/** Tries each source in order and returns the first forecast that works. */
export function createFallbackProvider(
  sources: { name: string; provider: WeatherProvider }[],
): WeatherProvider {
  return {
    async getForecast(lat, lon) {
      const failures: string[] = [];
      for (const { name, provider } of sources) {
        try {
          return await provider.getForecast(lat, lon);
        } catch (err) {
          log.warn("weather source failed", { source: name, err });
          failures.push(`${name}: ${err instanceof Error ? err.message : err}`);
        }
      }
      throw new Error(`All weather sources failed (${failures.join("; ")})`);
    },
  };
}

export function getWeatherProvider(name: string): WeatherProvider {
  switch (name) {
    case "open-meteo":
      return createFallbackProvider([
        { name: "open-meteo", provider: createOpenMeteoProvider() },
        { name: "nws", provider: createNwsProvider() },
      ]);
    case "nws":
      return createNwsProvider();
    default:
      throw new Error(`Unknown weather provider: ${name}`);
  }
}
