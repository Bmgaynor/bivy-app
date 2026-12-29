import type { MessagingConfig } from "./messaging";

export interface Config {
  port: number;
  messaging: MessagingConfig;
  anthropicApiKey: string;
  allowedNumbers: string;
  weatherProviderName: string;
}

// Everything comes from env vars: the homelab's Pulumi stack sets them on the
// container from GitHub Actions secrets, and local dev loads apps/api/.env.local.
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value)
      throw new Error(`Missing required environment variable ${name}`);
    return value;
  };

  // Only the selected provider's variables are required
  const loadMessaging = (): MessagingConfig => {
    const provider = env.MESSAGING_PROVIDER || "twilio";
    switch (provider) {
      case "twilio":
        return {
          provider,
          // The exact public URL configured as the Twilio number's webhook.
          // Twilio signs requests against this URL, and whatever proxy sits in
          // front of the server (Tailscale Funnel in production, ngrok locally)
          // may rewrite the host or path, so it's configured rather than
          // reconstructed from the request.
          webhookUrl: required("WEBHOOK_URL"),
          accountSid: required("TWILIO_ACCOUNT_SID"),
          authToken: required("TWILIO_AUTH_TOKEN"),
          fromNumber: required("TWILIO_FROM_NUMBER"),
        };
      case "sendblue":
        return {
          provider,
          apiKey: required("SENDBLUE_API_KEY"),
          apiSecret: required("SENDBLUE_API_SECRET"),
          fromNumber: required("SENDBLUE_FROM_NUMBER"),
          webhookSecret: required("SENDBLUE_WEBHOOK_SECRET"),
        };
      default:
        throw new Error(
          `Unknown MESSAGING_PROVIDER "${provider}" (use twilio or sendblue)`,
        );
    }
  };

  return {
    port: Number(env.PORT ?? 8787),
    messaging: loadMessaging(),
    anthropicApiKey: required("ANTHROPIC_API_KEY"),
    allowedNumbers: required("ALLOWED_NUMBERS"),
    weatherProviderName: env.WEATHER_PROVIDER ?? "open-meteo",
  };
}
