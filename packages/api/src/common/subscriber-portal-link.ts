import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';

/**
 * "Gérer ou résilier mon abonnement" link sent to a buyer (payment emails,
 * Telegram messages, bot /abonnement command). It opens the Stripe customer
 * portal of the creator's connected account, where the buyer can cancel at
 * the end of the paid period or change their card.
 *
 * The token is `<subscriptionId>.<HMAC>`: stateless, and whoever holds it can
 * open that portal, so it is only ever sent to the buyer and redacted from
 * request logs.
 */
const TOKEN_LABEL = 'sublynk:subscriber-portal-link:v1';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SUBSCRIBER_PORTAL_PATH = '/abonnement';

function tokenSignature(subscriptionId: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${TOKEN_LABEL}:${subscriptionId}`)
    .digest('base64url');
}

export function signSubscriberPortalToken(
  subscriptionId: string,
  secret: string,
): string {
  return `${subscriptionId}.${tokenSignature(subscriptionId, secret)}`;
}

/** Returns the subscription id the token was issued for, or null. */
export function verifySubscriberPortalToken(
  token: string,
  secret: string,
): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [subscriptionId, signature] = parts;
  if (!UUID_PATTERN.test(subscriptionId) || !signature) {
    return null;
  }

  const expected = Buffer.from(tokenSignature(subscriptionId, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  return subscriptionId;
}

/**
 * Only recurring Stripe subscriptions have something to manage in the portal:
 * one-time purchases and Telegram Stars payments don't.
 */
export function isStripeManagedSubscription(
  subscription: { externalId: string | null },
  stripeAccountId: string | null | undefined,
): boolean {
  return Boolean(
    subscription.externalId?.startsWith('sub_') && stripeAccountId,
  );
}

export function subscriberPortalSecret(config: ConfigService): string | null {
  return config.get<string>('JWT_ACCESS_SECRET') || null;
}

/** Public URL of the "manage my subscription" page, or null if unconfigured. */
export function buildSubscriberPortalUrl(
  config: ConfigService,
  subscriptionId: string,
): string | null {
  const secret = subscriberPortalSecret(config);
  const baseUrl =
    config.get<string>('FRONTEND_URL') ||
    config.get<string>('NEXT_PUBLIC_SITE_URL');
  if (!secret || !baseUrl) {
    return null;
  }
  const origin = baseUrl.split(',')[0].trim().replace(/\/+$/, '');
  return `${origin}${SUBSCRIBER_PORTAL_PATH}/${signSubscriberPortalToken(subscriptionId, secret)}`;
}
