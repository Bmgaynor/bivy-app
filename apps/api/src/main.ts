import express from "express";
import { loadConfig } from "./config";
import { createSmsHandler } from "./handler";
import { log } from "./log";

const config = loadConfig();
const app = express();

// Docker healthcheck (also reachable through Funnel, which is harmless)
app.get("/healthz", (_req, res) => {
  res.status(200).send("ok");
});

// Twilio posts webhooks as application/x-www-form-urlencoded, Sendblue as JSON
app.post(
  "/sms",
  express.urlencoded({ extended: false }),
  express.json(),
  createSmsHandler(config),
);

const server = app.listen(config.port, () => {
  const { messaging } = config;
  log.info("listening", {
    port: config.port,
    messagingProvider: messaging.provider,
    // For Twilio this must match the console exactly, so make it easy to check
    ...(messaging.provider === "twilio" && {
      webhookUrl: messaging.webhookUrl,
    }),
  });
});

// `docker stop` sends SIGTERM; let in-flight webhooks finish their reply
process.on("SIGTERM", () => {
  log.info("shutting down");
  server.close(() => process.exit(0));
});
