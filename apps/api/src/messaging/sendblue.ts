import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Request } from "express";
import type { MessagingProvider } from "./types";

const SEND_URL = "https://api.sendblue.co/api/send-message";
const SEND_TIMEOUT_MS = 10_000;
const SIGNATURE_MAX_AGE_S = 5 * 60;

export interface SendblueProviderConfig {
  apiKey: string;
  apiSecret: string;
  /** The Sendblue line replies come from (required on shared-line plans). */
  fromNumber: string;
  /** The secret set on the Sendblue account's `receive` webhook. */
  webhookSecret: string;
}

interface SendblueInbound {
  content?: string;
  from_number?: string;
  message_handle?: string;
  is_outbound?: boolean;
  is_reaction?: boolean;
  status?: string;
  message_type?: string;
  group_id?: string;
}

// Hashing first gives timingSafeEqual the equal lengths it needs
const sha256 = (s: string) => createHash("sha256").update(s).digest();
const safeEqual = (a: string, b: string) =>
  timingSafeEqual(sha256(a), sha256(b));

const rawBodies = new WeakMap<IncomingMessage, Buffer>();

/** `verify` hook for express.json(): signatures cover the exact bytes sent. */
export function keepRawBody(req: IncomingMessage, _res: unknown, raw: Buffer) {
  rawBodies.set(req, raw);
}

/** `X-Sendblue-Signature: t=<unix seconds>,v1=<hex HMAC of "t.body">` */
function isSignatureValid(req: Request, header: string, secret: string) {
  const timestamp = /(?:^|,)\s*t=(\d+)/.exec(header)?.[1];
  const signature = /(?:^|,)\s*v1=([0-9a-f]+)/i.exec(header)?.[1];
  const raw = rawBodies.get(req);
  if (!timestamp || !signature || !raw) return false;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (age > SIGNATURE_MAX_AGE_S) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(raw)
    .digest("hex");
  return safeEqual(signature.toLowerCase(), expected);
}

/** Sendblue adapter: JSON webhooks in, REST API out. */
export function createSendblueProvider(
  cfg: SendblueProviderConfig,
): MessagingProvider {
  return {
    parseInbound(req: Request) {
      const msg = (req.body ?? {}) as SendblueInbound;
      const isDirectMessage =
        msg.status === "RECEIVED" &&
        !msg.is_outbound &&
        !msg.is_reaction &&
        !msg.group_id &&
        msg.message_type !== "group";
      if (!isDirectMessage) return null;
      return {
        from: msg.from_number ?? "",
        body: msg.content ?? "",
        id: msg.message_handle,
      };
    },

    // Which header arrives depends on the account's signing mode: "legacy"
    // sends the shared secret itself, "raw_body_sha256" signs the body with it.
    // Either one proves the sender knows the secret.
    verify(req: Request) {
      const signature = req.header("x-sendblue-signature");
      if (signature && isSignatureValid(req, signature, cfg.webhookSecret)) {
        return true;
      }
      const secret = req.header("sb-signing-secret");
      return !!secret && safeEqual(secret, cfg.webhookSecret);
    },

    async send(to: string, body: string) {
      const res = await fetch(SEND_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "sb-api-key-id": cfg.apiKey,
          "sb-api-secret-key": cfg.apiSecret,
        },
        body: JSON.stringify({
          number: to,
          from_number: cfg.fromNumber,
          content: body,
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });

      const result = (await res.json().catch(() => ({}))) as {
        status?: string;
        error_key?: string | null;
        error_message?: string | null;
      };
      // A declined message can still come back as a 2xx
      const rejected =
        result.status === "ERROR" || result.status === "DECLINED";
      if (!res.ok || rejected) {
        const reason = result.error_key ?? result.error_message ?? "no details";
        throw new Error(
          `Sendblue send failed: HTTP ${res.status} ${result.status ?? ""} (${reason})`,
        );
      }
    },
  };
}
