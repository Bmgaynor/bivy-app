import express from "express";
import type { Config } from "./config";
import { createSmsHandler } from "./handler";
import { keepRawBody } from "./messaging/sendblue";

/** The Express app without a listener, so tests can boot it on any port. */
export function createApp(config: Config) {
  const app = express();

  // Docker healthcheck (also reachable through Funnel, which is harmless)
  app.get("/healthz", (_req, res) => {
    res.status(200).send("ok");
  });

  // Twilio posts webhooks as application/x-www-form-urlencoded, Sendblue as JSON
  app.post(
    "/sms",
    express.urlencoded({ extended: false }),
    express.json({ verify: keepRawBody }),
    createSmsHandler(config),
  );

  return app;
}
