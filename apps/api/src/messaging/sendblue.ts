import { createHash, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import type { MessagingProvider } from "./types";

const SEND_URL = "https://api.sendblue.co/api/send-message";
const SEND_TIMEOUT_MS = 10_000;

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

const sha256 = (s: string) => createHash("sha256").update(s).digest();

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

    // Sendblue's default ("legacy") signing mode sends the shared secret itself
    // in a header rather than signing the body. Hashing first gives
    // timingSafeEqual the equal lengths it needs.
    verify(req: Request) {
      const provided = req.header("sb-signing-secret");
      if (!provided) return false;
      return timingSafeEqual(sha256(provided), sha256(cfg.webhookSecret));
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
