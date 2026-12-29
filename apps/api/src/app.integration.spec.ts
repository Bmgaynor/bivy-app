import { createHmac } from "node:crypto";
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
import type { Config } from "./config";
import { FORECAST_UNAVAILABLE, HELP_REPLY, USAGE_HINT } from "./sms";

// Boots the real server on a random port, once per messaging provider, and posts
// signed webhooks to it. Only the outbound network calls (Twilio, Sendblue,
// Open-Meteo, Anthropic) are faked.

const from = "+14155551234";
const stranger = "+19995551111";
const bivy = "+18005551234";

const twilioConfig = {
  provider: "twilio" as const,
  webhookUrl: "https://homelab.example.ts.net/sms",
  accountSid: "ACtest",
  authToken: "test-auth-token",
  fromNumber: bivy,
};
const sendblueConfig = {
  provider: "sendblue" as const,
  apiKey: "test-key",
  apiSecret: "test-secret",
  fromNumber: bivy,
  webhookSecret: "test-hook-secret",
};
const configFor = (messaging: Config["messaging"]): Config => ({
  port: 0,
  messaging,
  anthropicApiKey: "test-anthropic-key",
  allowedNumbers: from,
  weatherProviderName: "open-meteo",
});

const openMeteoFixture = JSON.parse(
  readFileSync(
    new URL("../fixtures/open-meteo-response.json", import.meta.url),
    "utf8",
  ),
);

const realFetch = globalThis.fetch;
const outboundFetch = vi.fn<typeof fetch>();
const twilioRequest = vi.spyOn(twilio.RequestClient.prototype, "request");

const servers: Server[] = [];
let twilioUrl: string;
let sendblueUrl: string;

async function boot(messaging: Config["messaging"]): Promise<string> {
  const server = await new Promise<Server>((resolve, reject) => {
    const s = createApp(configFor(messaging)).listen(
      0,
      "127.0.0.1",
      (err?: Error) => (err ? reject(err) : resolve(s)),
    );
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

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
    if (hostname === "api.sendblue.co") return json({ status: "QUEUED" });
    throw new Error(`Unexpected outbound request to ${hostname}`);
  });
}

function postSms(
  params: Record<string, string>,
  signature = twilio.getExpectedTwilioSignature(
    twilioConfig.authToken,
    twilioConfig.webhookUrl,
    params,
  ),
) {
  return realFetch(`${twilioUrl}/sms`, {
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
  twilioUrl = await boot(twilioConfig);
  sendblueUrl = await boot(sendblueConfig);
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
  for (const server of servers) {
    await new Promise((resolve) => server.close(resolve));
  }
});

describe("GET /healthz", () => {
  it("reports the server is running", async () => {
    const res = await realFetch(`${twilioUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
});

describe("POST /sms from Twilio", () => {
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
        From: bivy,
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
      twilioConfig.authToken,
      twilioConfig.webhookUrl,
      { From: stranger, Body: "HELP" },
    );
    const res = await postSms({ From: from, Body: "HELP" }, signature);

    expect(res.status).toBe(403);
    expect(sentMessages()).toEqual([]);
  });

  it("stays silent for a sender who isn't allowlisted", async () => {
    await expectAck(await postSms({ From: stranger, Body: "HELP" }));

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

describe("POST /sms from Sendblue", () => {
  const { webhookSecret } = sendblueConfig;
  let lastHandle = 0;

  function message(overrides: Record<string, unknown> = {}) {
    return {
      accountEmail: "bivy@example.com",
      content: "47.5,-121.8 | wind?",
      is_outbound: false,
      status: "RECEIVED",
      message_handle: `handle-${++lastHandle}`,
      from_number: from,
      number: from,
      to_number: bivy,
      message_type: "message",
      group_id: "",
      service: "iMessage",
      ...overrides,
    };
  }

  function post(
    body: string,
    headers: Record<string, string> = { "sb-signing-secret": webhookSecret },
  ) {
    return realFetch(`${sendblueUrl}/sms`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
    });
  }

  function sign(body: string, { ageSeconds = 0, secret = webhookSecret } = {}) {
    const t = Math.floor(Date.now() / 1000) - ageSeconds;
    const v1 = createHmac("sha256", secret)
      .update(`${t}.${body}`)
      .digest("hex");
    return { "X-Sendblue-Signature": `t=${t},v1=${v1}` };
  }

  function outboundHosts() {
    return outboundFetch.mock.calls.map(
      ([input]) => new URL(String(input)).hostname,
    );
  }

  function sent() {
    return outboundFetch.mock.calls
      .filter(([input]) => String(input).includes("api.sendblue.co"))
      .map(([, init]) => JSON.parse(String(init?.body)));
  }

  it("answers a question end to end", async () => {
    await expectAck(await post(JSON.stringify(message())));

    expect(outboundHosts()).toEqual([
      "api.open-meteo.com",
      "api.anthropic.com",
      "api.sendblue.co",
    ]);
    expect(sent()).toEqual([
      { number: from, from_number: bivy, content: "Clear this afternoon." },
    ]);
    expect(twilioRequest).not.toHaveBeenCalled();
  });

  it("accepts a signed body without the legacy secret header", async () => {
    // Spacing that JSON.stringify wouldn't reproduce: the raw bytes are signed
    const body = JSON.stringify(message({ content: "HELP" }), null, 3);
    await expectAck(await post(body, sign(body)));

    expect(sent()).toEqual([expect.objectContaining({ content: HELP_REPLY })]);
  });

  it("rejects a wrong or missing secret", async () => {
    const body = JSON.stringify(message());
    const bad: Record<string, string>[] = [
      { "sb-signing-secret": "wrong" },
      {},
      sign(body, { secret: "wrong" }),
      sign(body, { ageSeconds: 600 }),
      sign(body.replace("wind", "snow")),
      { "X-Sendblue-Signature": "garbage" },
    ];
    for (const headers of bad) {
      expect((await post(body, headers)).status).toBe(403);
    }
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it("answers a redelivered message once", async () => {
    const body = JSON.stringify(message());
    // Sendblue can retry while the first delivery is still being answered
    const responses = await Promise.all([post(body), post(body)]);
    responses.push(await post(body));

    for (const res of responses) await expectAck(res);
    expect(sent()).toHaveLength(1);
  });

  it.each([
    ["a stranger", { from_number: stranger }],
    ["a tapback", { is_reaction: true }],
    ["a group chat", { group_id: "group-1", message_type: "group" }],
    ["its own outbound message", { is_outbound: true, status: "SENT" }],
    ["STOP", { content: "STOP" }],
  ])("stays silent for %s", async (_name, overrides) => {
    await expectAck(await post(JSON.stringify(message(overrides))));

    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it("sends the fallback when the forecast is down", async () => {
    mockUpstreams({ weatherStatus: 503 });
    await expectAck(await post(JSON.stringify(message())));

    expect(sent()).toEqual([
      expect.objectContaining({ content: FORECAST_UNAVAILABLE }),
    ]);
  });
});
