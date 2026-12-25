import Anthropic from "@anthropic-ai/sdk";
import { parseMessage } from "@bivy-app/sms-format";
import type { Request, Response } from "express";
import { isAllowed, parseAllowlist } from "./auth";
import { askWeatherQuestion } from "./claude";
import type { Config } from "./config";
import { log } from "./log";
import { createMessagingProvider } from "./messaging";
import {
  FORECAST_UNAVAILABLE,
  HELP_REPLY,
  isHelpRequest,
  isStopRequest,
  USAGE_HINT,
} from "./sms";
import { getWeatherProvider } from "./weather";

// TwiML acknowledgement sent after the real reply has already gone out via
// the messaging provider's REST API (see messaging/) — the webhook response
// itself never carries the answer. Sendblue only looks at the 200.
const EMPTY_TWIML =
  '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function sendTwimlAck(res: Response) {
  res.set("Content-Type", "text/xml").status(200).send(EMPTY_TWIML);
}

const REMEMBERED_MESSAGE_IDS = 200;

/**
 * Remembers recent message ids so a redelivered webhook isn't answered twice.
 * In memory only: a restart forgets them, which costs at most a repeat reply.
 */
function createDuplicateCheck() {
  const seen = new Set<string>();
  return (id: string): boolean => {
    if (seen.has(id)) return true;
    seen.add(id);
    if (seen.size > REMEMBERED_MESSAGE_IDS) {
      const [oldest] = seen;
      seen.delete(oldest);
    }
    return false;
  };
}

/** verify → allowlist → parse → weather → claude → send */
export function createSmsHandler(config: Config) {
  const provider = createMessagingProvider(config.messaging);
  const isDuplicate = createDuplicateCheck();
  const allowlist = parseAllowlist(config.allowedNumbers);
  const weatherProvider = getWeatherProvider(config.weatherProviderName);
  const client = new Anthropic({ apiKey: config.anthropicApiKey });

  return async (req: Request, res: Response) => {
    const startedAt = Date.now();

    if (!provider.verify(req)) {
      log.warn("rejected request with invalid webhook signature", {
        provider: config.messaging.provider,
      });
      res.status(403).send();
      return;
    }

    const inbound = provider.parseInbound(req);
    if (!inbound) {
      log.info("ignored webhook that isn't a direct inbound message");
      sendTwimlAck(res);
      return;
    }

    const { from, body, id } = inbound;
    if (id && isDuplicate(id)) {
      log.warn("ignored redelivered message", { from, id });
      sendTwimlAck(res);
      return;
    }

    log.info("received sms", { from, bodyLength: body.length });

    if (!isAllowed(from, allowlist)) {
      // Silent per the Definition of Done — a non-allowlisted number gets no reply.
      log.warn("rejected non-allowlisted sender", { from });
      sendTwimlAck(res);
      return;
    }

    if (isStopRequest(body)) {
      // The messaging service records the opt-out; replying would break it.
      log.info("stop request", { from });
      sendTwimlAck(res);
      return;
    }

    if (isHelpRequest(body)) {
      log.info("help request", { from });
      await provider
        .send(from, HELP_REPLY)
        .catch((err) => log.error("send failed", { from, err }));
      sendTwimlAck(res);
      return;
    }

    const parsed = parseMessage(body);
    if (!parsed) {
      log.info("unparseable message, sending usage hint", { from });
      await provider
        .send(from, USAGE_HINT)
        .catch((err) => log.error("send failed", { from, err }));
      sendTwimlAck(res);
      return;
    }

    try {
      const weather = await weatherProvider.getForecast(parsed.lat, parsed.lon);
      const reply = await askWeatherQuestion(client, weather, parsed.question);
      await provider.send(from, reply);
      log.info("replied", {
        from,
        durationMs: Date.now() - startedAt,
        replyLength: reply.length,
      });
    } catch (err) {
      log.error("handler failure", { from, err });
      await provider
        .send(from, FORECAST_UNAVAILABLE)
        .catch((sendErr) => log.error("send failed", { from, err: sendErr }));
    }

    sendTwimlAck(res);
  };
}
