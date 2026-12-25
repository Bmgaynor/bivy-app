import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import twilio from "twilio";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "./app";
import { FORECAST_UNAVAILABLE, HELP_REPLY, USAGE_HINT } from "./sms";

// Boots the real server on a random port and posts signed webhooks to it.
// Only the three outbound network calls (Twilio, Open-Meteo, Anthropic) are faked.

const config = {
  port: 0,
  webhookUrl: "https://homelab.example.ts.net/sms",
  anthropicApiKey: "test-anthropic-key",
  twilioAccountSid: "ACtest",
  twilioAuthToken: "test-auth-token",
  twilioFromNumber: "+18005551234",
  allowedNumbers: "+14155551234",
  weatherProviderName: "open-meteo",
};

const openMeteoFixture = JSON.parse(
  readFileSync(
    new URL("../fixtures/open-meteo-response.json", import.meta.url),
    "utf8",
  ),
);

const realFetch = globalThis.fetch;
const outboundFetch = vi.fn<typeof fetch>();
const twilioRequest = vi.spyOn(twilio.RequestClient.prototype, "request");

let server: Server;
let baseUrl: string;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockUpstreams({ weatherStatus = 200 } = {}) {
  outboundFetch.mockImplementation(async (input) => {
    const { hostname } = new URL(
      input instanceof Request ? input.url : String(input),
    );
    if (hostname === "api.open-meteo.com")
      return json(openMeteoFixture, weatherStatus);
    if (hostname === "api.anthropic.com")
      return json({
        id: "msg_test",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "Clear this afternoon." }],
      });
    throw new Error(`Unexpected outbound request to ${hostname}`);
  });
}

function postSms(
  params: Record<string, string>,
  signature = twilio.getExpectedTwilioSignature(
    config.twilioAuthToken,
    config.webhookUrl,
    params,
  ),
) {
  return realFetch(`${baseUrl}/sms`, {
    method: "POST",
    headers: { "X-Twilio-Signature": signature },
    body: new URLSearchParams(params),
  });
}

function sentMessages() {
  return twilioRequest.mock.calls.map(([opts]) => opts.data);
}

async function expectAck(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/xml");
  expect(await res.text()).toContain("<Response></Response>");
}

beforeAll(async () => {
  vi.stubGlobal("fetch", outboundFetch);
  await new Promise<void>((resolve, reject) => {
    server = createApp(config).listen(0, "127.0.0.1", (err?: Error) =>
      err ? reject(err) : resolve(),
    );
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  twilioRequest.mockResolvedValue({
    statusCode: 201,
    body: { sid: "SMtest" },
  } as never);
  mockUpstreams();
});

afterEach(() => {
  twilioRequest.mockReset();
  outboundFetch.mockReset();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

describe("GET /healthz", () => {
  it("reports the server is running", async () => {
    const res = await realFetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
});

describe("POST /sms", () => {
  const from = "+14155551234";

  it("answers a signed question through Twilio's REST API", async () => {
    await expectAck(await postSms({ From: from, Body: "47.5,-121.8 | wind?" }));

    const hosts = outboundFetch.mock.calls.map(
      ([input]) => new URL(String(input)).hostname,
    );
    expect(hosts).toEqual(["api.open-meteo.com", "api.anthropic.com"]);
    expect(twilioRequest.mock.calls[0][0].uri).toContain(
      "/Accounts/ACtest/Messages.json",
    );
    expect(sentMessages()).toEqual([
      {
        To: from,
        From: config.twilioFromNumber,
        Body: "Clear this afternoon.",
      },
    ]);
  });

  it("rejects a bad signature", async () => {
    const res = await postSms({ From: from, Body: "HELP" }, "not-a-signature");

    expect(res.status).toBe(403);
    expect(sentMessages()).toEqual([]);
  });

  it("rejects a body changed after signing", async () => {
    const signature = twilio.getExpectedTwilioSignature(
      config.twilioAuthToken,
      config.webhookUrl,
      { From: "+19995551111", Body: "HELP" },
    );
    const res = await postSms({ From: from, Body: "HELP" }, signature);

    expect(res.status).toBe(403);
    expect(sentMessages()).toEqual([]);
  });

  it("stays silent for a sender who isn't allowlisted", async () => {
    await expectAck(await postSms({ From: "+19995551111", Body: "HELP" }));

    expect(sentMessages()).toEqual([]);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["HELP", HELP_REPLY],
    ["hello", USAGE_HINT],
  ])("replies to %s without calling upstreams", async (body, reply) => {
    await expectAck(await postSms({ From: from, Body: body }));

    expect(sentMessages()).toEqual([expect.objectContaining({ Body: reply })]);
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it("sends the fallback when the forecast is down", async () => {
    mockUpstreams({ weatherStatus: 503 });

    await expectAck(await postSms({ From: from, Body: "47.5,-121.8 | wind?" }));

    expect(sentMessages()).toEqual([
      expect.objectContaining({ Body: FORECAST_UNAVAILABLE }),
    ]);
  });
});
