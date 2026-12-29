import type { Request } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSendblueProvider } from "./sendblue";

const provider = createSendblueProvider({
  apiKey: "sb-key",
  apiSecret: "sb-secret",
  fromNumber: "+18005551234",
  webhookSecret: "hook-secret",
});

const inbound = {
  content: "47.5,-121.8 | wind?",
  is_outbound: false,
  status: "RECEIVED",
  message_handle: "msg-1",
  from_number: "+14155551234",
  number: "+14155551234",
  to_number: "+18005551234",
  message_type: "message",
  group_id: "",
  service: "iMessage",
};

function fakeRequest(body: unknown, secret?: string) {
  return {
    body,
    header: (name: string) =>
      name === "sb-signing-secret" ? secret : undefined,
  } as unknown as Request;
}

describe("parseInbound", () => {
  it("extracts sender, text and message id", () => {
    expect(provider.parseInbound(fakeRequest(inbound))).toEqual({
      from: "+14155551234",
      body: "47.5,-121.8 | wind?",
      id: "msg-1",
    });
  });

  it.each([
    ["outbound message", { is_outbound: true }],
    ["delivery status", { status: "DELIVERED" }],
    ["reaction", { is_reaction: true }],
    ["group message", { group_id: "group-1" }],
  ])("ignores a %s", (_name, overrides) => {
    const req = fakeRequest({ ...inbound, ...overrides });
    expect(provider.parseInbound(req)).toBeNull();
  });

  it("ignores a missing body", () => {
    expect(provider.parseInbound(fakeRequest(undefined))).toBeNull();
  });
});

describe("verify", () => {
  it("accepts only the configured secret", () => {
    expect(provider.verify(fakeRequest(inbound, "hook-secret"))).toBe(true);
    expect(provider.verify(fakeRequest(inbound, "wrong"))).toBe(false);
    expect(provider.verify(fakeRequest(inbound))).toBe(false);
  });
});

describe("send", () => {
  const mockFetch = vi.fn();
  beforeEach(() => vi.stubGlobal("fetch", mockFetch));
  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  it("posts the reply to Sendblue", async () => {
    mockFetch.mockResolvedValue(Response.json({ status: "QUEUED" }));
    await provider.send("+14155551234", "Clear this afternoon.");

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://api.sendblue.co/api/send-message");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "sb-api-key-id": "sb-key",
      "sb-api-secret-key": "sb-secret",
    });
    expect(JSON.parse(init.body)).toEqual({
      number: "+14155551234",
      from_number: "+18005551234",
      content: "Clear this afternoon.",
    });
  });

  it("throws on an HTTP error, even without a JSON body", async () => {
    mockFetch.mockResolvedValue(new Response("nope", { status: 401 }));
    await expect(provider.send("+14155551234", "hi")).rejects.toThrow(
      "HTTP 401",
    );
  });

  it("throws when Sendblue declines the message with a 200", async () => {
    mockFetch.mockResolvedValue(
      Response.json({ status: "DECLINED", error_key: "OPTED_OUT" }),
    );
    await expect(provider.send("+14155551234", "hi")).rejects.toThrow(
      "OPTED_OUT",
    );
  });
});
