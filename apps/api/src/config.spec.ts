import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";

const env = {
  WEBHOOK_URL: "https://homelab.example.ts.net/sms",
  ANTHROPIC_API_KEY: "key",
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_AUTH_TOKEN: "token",
  TWILIO_FROM_NUMBER: "+18005551234",
  ALLOWED_NUMBERS: "+14155551234",
};

describe("loadConfig", () => {
  it("defaults the port and weather provider", () => {
    const config = loadConfig(env);
    expect(config.port).toBe(8787);
    expect(config.weatherProviderName).toBe("open-meteo");
    expect(config.messaging).toEqual({
      provider: "twilio",
      webhookUrl: env.WEBHOOK_URL,
      accountSid: "AC123",
      authToken: "token",
      fromNumber: "+18005551234",
    });
  });

  it("reads PORT and WEATHER_PROVIDER when set", () => {
    const config = loadConfig({ ...env, PORT: "9000", WEATHER_PROVIDER: "x" });
    expect(config.port).toBe(9000);
    expect(config.weatherProviderName).toBe("x");
  });

  it("throws naming the first missing required variable", () => {
    const { TWILIO_AUTH_TOKEN: _, ...missing } = env;
    expect(() => loadConfig(missing)).toThrow("TWILIO_AUTH_TOKEN");
  });

  const sendblueEnv = {
    MESSAGING_PROVIDER: "sendblue",
    ANTHROPIC_API_KEY: "key",
    ALLOWED_NUMBERS: "+14155551234",
    SENDBLUE_API_KEY: "sb-key",
    SENDBLUE_API_SECRET: "sb-secret",
    SENDBLUE_FROM_NUMBER: "+18005551234",
    SENDBLUE_WEBHOOK_SECRET: "hook-secret",
  };

  it("loads Sendblue without needing any Twilio variables", () => {
    expect(loadConfig(sendblueEnv).messaging).toEqual({
      provider: "sendblue",
      apiKey: "sb-key",
      apiSecret: "sb-secret",
      fromNumber: "+18005551234",
      webhookSecret: "hook-secret",
    });
  });

  it("refuses to start Sendblue without a webhook secret", () => {
    const { SENDBLUE_WEBHOOK_SECRET: _, ...missing } = sendblueEnv;
    expect(() => loadConfig(missing)).toThrow("SENDBLUE_WEBHOOK_SECRET");
  });

  it("rejects an unknown messaging provider", () => {
    expect(() => loadConfig({ ...env, MESSAGING_PROVIDER: "pager" })).toThrow(
      'Unknown MESSAGING_PROVIDER "pager"',
    );
  });
});
