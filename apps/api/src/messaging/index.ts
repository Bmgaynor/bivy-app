import {
  createSendblueProvider,
  type SendblueProviderConfig,
} from "./sendblue";
import { createTwilioProvider, type TwilioProviderConfig } from "./twilio";
import type { MessagingProvider } from "./types";

export type MessagingConfig =
  | ({ provider: "twilio" } & TwilioProviderConfig)
  | ({ provider: "sendblue" } & SendblueProviderConfig);

export function createMessagingProvider(
  config: MessagingConfig,
): MessagingProvider {
  return config.provider === "sendblue"
    ? createSendblueProvider(config)
    : createTwilioProvider(config);
}
