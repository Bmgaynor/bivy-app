import { createApp } from "./app";
import { loadConfig } from "./config";
import { log } from "./log";

const config = loadConfig();

const server = createApp(config).listen(config.port, () => {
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
