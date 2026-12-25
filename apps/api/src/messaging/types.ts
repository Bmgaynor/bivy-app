import type { Request } from "express";

export interface InboundMessage {
  from: string;
  body: string;
  /** Provider's message id, used to drop redelivered webhooks. */
  id?: string;
}

/**
 * Abstraction over the messaging service. Implementations: ./twilio.ts (SMS)
 * and ./sendblue.ts (iMessage). `MESSAGING_PROVIDER` picks one at startup.
 */
export interface MessagingProvider {
  /** Null means a genuine webhook that isn't a message to answer. */
  parseInbound(req: Request): InboundMessage | null;
  verify(req: Request): boolean;
  send(to: string, body: string): Promise<void>;
}
