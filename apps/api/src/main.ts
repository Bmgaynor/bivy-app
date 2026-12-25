import { createApp } from "./app";
import { loadConfig } from "./config";
import { log } from "./log";

const config = loadConfig();

const server = createApp(config).listen(config.port, () => {
  log.info("listening", { port: config.port, webhookUrl: config.webhookUrl });
});

// `docker stop` sends SIGTERM; let in-flight webhooks finish their reply
process.on("SIGTERM", () => {
  log.info("shutting down");
  server.close(() => process.exit(0));
});
