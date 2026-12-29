import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { log } from "./log";
import {
  createFallbackProvider,
  createNwsProvider,
  createOpenMeteoProvider,
  describeWeatherCode,
  getWeatherProvider,
  parseNwsHourlyResponse,
  parseNwsPoint,
  parseOpenMeteoResponse,
  WeatherParseError,
} from "./weather";

const readFixture = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, "../fixtures", name), "utf-8"));

const fixture = readFixture("open-meteo-response.json");
// Built from the documented format, not captured from a live response
const nwsPoint = readFixture("nws-point-response.json");
const nwsHourly = readFixture("nws-hourly-response.json");
const nwsNow = "2026-07-28T21:10:00.000Z"; // 2:10 PM in the fixture's time zone
const spot = { lat: 47.5, lon: -121.8 };

vi.mock("./log", () => ({
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

describe("parseOpenMeteoResponse", () => {
  it("extracts periods at the expected offsets", () => {
    const summary = parseOpenMeteoResponse(fixture, "2026-07-28T00:00:00.000Z");

    expect(summary.fetchedAt).toBe("2026-07-28T00:00:00.000Z");
    expect(summary.location).toEqual({ lat: 47.5, lon: -121.8 });
    expect(summary.periods).toHaveLength(4);
    expect(summary.periods.map((p) => p.label)).toEqual([
      "Overnight",
      "Morning",
      "Afternoon",
      "Evening",
    ]);
  });

  it("maps weather codes to short forecasts", () => {
    const summary = parseOpenMeteoResponse(fixture);
    expect(summary.periods[2]).toMatchObject({
      tempF: 70,
      windMph: 15,
      windDirDeg: 245,
      precipChancePct: 15,
      shortForecast: "Mostly clear",
    });
  });

  it("throws WeatherParseError on malformed input", () => {
    expect(() => parseOpenMeteoResponse({ latitude: 1 })).toThrow(
      WeatherParseError,
    );
    expect(() => parseOpenMeteoResponse(null)).toThrow(WeatherParseError);
    expect(() => parseOpenMeteoResponse("nope")).toThrow(WeatherParseError);
  });

  it("throws when hourly arrays are empty", () => {
    const empty = {
      ...fixture,
      hourly: { ...fixture.hourly, time: [] },
    };
    expect(() => parseOpenMeteoResponse(empty)).toThrow(WeatherParseError);
  });
});

describe("describeWeatherCode", () => {
  it("returns a known label", () => {
    expect(describeWeatherCode(0)).toBe("Clear");
    expect(describeWeatherCode(95)).toBe("Thunderstorm");
  });

  it("falls back for unknown codes", () => {
    expect(describeWeatherCode(9999)).toBe("Unknown conditions");
  });
});

describe("createOpenMeteoProvider", () => {
  it("fetches, parses, and returns a ForecastSummary", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => fixture,
    });
    const provider = createOpenMeteoProvider(
      fetchMock as unknown as typeof fetch,
    );

    const summary = await provider.getForecast(47.5, -121.8);

    expect(summary.periods).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0];
    expect(url).toContain("latitude=47.5");
    expect(url).toContain("longitude=-121.8");
  });

  it("throws when the response is not ok", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    const provider = createOpenMeteoProvider(
      fetchMock as unknown as typeof fetch,
    );

    await expect(provider.getForecast(47.5, -121.8)).rejects.toThrow(
      WeatherParseError,
    );
  });
});

describe("parseNwsPoint", () => {
  it("returns the hourly forecast URL", () => {
    expect(parseNwsPoint(nwsPoint)).toBe(
      "https://api.weather.gov/gridpoints/SEW/148,62/forecast/hourly",
    );
  });

  it.each([
    ["no forecast there", { properties: { forecastHourly: null } }],
    [
      "a URL on another site",
      { properties: { forecastHourly: "https://example.com/hourly" } },
    ],
    ["an unknown shape", { title: "Not Found" }],
    ["null", null],
  ])("throws on %s", (_name, raw) => {
    expect(() => parseNwsPoint(raw)).toThrow(WeatherParseError);
  });
});

describe("parseNwsHourlyResponse", () => {
  const withFirstHour = (overrides: Record<string, unknown>) => {
    const [first, ...rest] = nwsHourly.properties.periods;
    return { properties: { periods: [{ ...first, ...overrides }, ...rest] } };
  };

  it("summarizes the next day from now, like Open-Meteo's", () => {
    const summary = parseNwsHourlyResponse(nwsHourly, spot, nwsNow);

    expect(summary.fetchedAt).toBe(nwsNow);
    expect(summary.location).toEqual(spot);
    expect(summary.periods.map((p) => p.label)).toEqual([
      "Afternoon",
      "Evening",
      "Overnight",
      "Morning",
    ]);
    expect(summary.periods[1]).toEqual({
      label: "Evening",
      tempF: 64,
      windMph: 9,
      windDirDeg: 247.5,
      precipChancePct: 18,
      shortForecast: "Partly Sunny",
    });
  });

  it("skips hours that are already over", () => {
    const later = "2026-07-28T22:30:00.000Z";
    const [first] = parseNwsHourlyResponse(nwsHourly, spot, later).periods;
    // Also a range, "5 to 10 mph": the high end counts
    expect(first).toMatchObject({ tempF: 69, windMph: 10 });
  });

  it("throws when every hour is over", () => {
    const nextWeek = "2026-08-04T00:00:00.000Z";
    expect(() => parseNwsHourlyResponse(nwsHourly, spot, nextWeek)).toThrow(
      WeatherParseError,
    );
  });

  it("leaves out a wind direction or precip chance NWS doesn't give", () => {
    const raw = withFirstHour({
      windDirection: "",
      probabilityOfPrecipitation: { value: null },
    });
    const [first] = parseNwsHourlyResponse(raw, spot, nwsNow).periods;
    expect(first).toMatchObject({ windDirDeg: null, precipChancePct: null });
  });

  it.each([
    ["Celsius", { temperatureUnit: "C" }],
    ["a missing temperature", { temperature: null }],
    ["metric wind", { windSpeed: "10 km/h" }],
  ])("throws on %s instead of guessing", (_name, overrides) => {
    expect(() =>
      parseNwsHourlyResponse(withFirstHour(overrides), spot, nwsNow),
    ).toThrow(WeatherParseError);
  });
});

describe("createNwsProvider", () => {
  it("looks up the grid point, then its hourly forecast", async () => {
    vi.useFakeTimers({ now: new Date(nwsNow), toFake: ["Date"] });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(nwsPoint))
      .mockResolvedValueOnce(Response.json(nwsHourly));

    const summary = await createNwsProvider(fetchMock).getForecast(
      47.512345,
      -121.8,
    );
    vi.useRealTimers();

    expect(summary.periods).toHaveLength(4);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.weather.gov/points/47.5123,-121.8",
      "https://api.weather.gov/gridpoints/SEW/148,62/forecast/hourly",
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.headers["User-Agent"]).toContain("bivy@bradgaynor.com");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("says when NWS doesn't cover the location", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 404 }));
    await expect(
      createNwsProvider(fetchMock).getForecast(45.9, 7.6),
    ).rejects.toThrow("NWS doesn't cover this location");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("createFallbackProvider", () => {
  const summary = parseOpenMeteoResponse(fixture);
  const source = (name: string, getForecast: () => Promise<unknown>) => ({
    name,
    provider: { getForecast: vi.fn(getForecast) as never },
  });

  it("doesn't touch the second source when the first works", async () => {
    const first = source("first", async () => summary);
    const second = source("second", async () => summary);
    const provider = createFallbackProvider([first, second]);

    expect(await provider.getForecast(47.5, -121.8)).toBe(summary);
    expect(second.provider.getForecast).not.toHaveBeenCalled();
  });

  it("uses the second source when the first fails, and logs it", async () => {
    const err = new Error("down");
    const provider = createFallbackProvider([
      source("first", async () => Promise.reject(err)),
      source("second", async () => summary),
    ]);

    expect(await provider.getForecast(47.5, -121.8)).toBe(summary);
    expect(log.warn).toHaveBeenCalledWith("weather source failed", {
      source: "first",
      err,
    });
  });

  it("names every failure when nothing works", async () => {
    const provider = createFallbackProvider([
      source("first", async () => Promise.reject(new Error("down"))),
      source("second", async () => Promise.reject(new Error("not covered"))),
    ]);
    await expect(provider.getForecast(45.9, 7.6)).rejects.toThrow(
      "first: down; second: not covered",
    );
  });
});

describe("getWeatherProvider", () => {
  it("backs open-meteo up with NWS", async () => {
    vi.useFakeTimers({ now: new Date(nwsNow), toFake: ["Date"] });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("open-meteo")) throw new TypeError("fetch failed");
      return Response.json(url.includes("/points/") ? nwsPoint : nwsHourly);
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const summary = await getWeatherProvider("open-meteo").getForecast(
        spot.lat,
        spot.lon,
      );
      expect(summary.periods).toHaveLength(4);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("returns the nws provider by name", () => {
    expect(getWeatherProvider("nws")).toBeDefined();
  });

  it("throws for an unknown provider name", () => {
    expect(() => getWeatherProvider("bogus")).toThrow(
      /Unknown weather provider/,
    );
  });
});
