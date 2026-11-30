import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SubscriptionStatus } from '@prisma/client';
import Stripe from 'stripe';
import { PrismaService } from '../../prisma/prisma.service';
import {
  buildSubscriberPortalUrl,
  isStripeManagedSubscription,
  subscriberPortalSecret,
  verifySubscriberPortalToken,
} from '../../common/subscriber-portal-link';

/** Marks the portal configuration Sublynk created on a connected account. */
const PORTAL_CONFIGURATION_METADATA_KEY = 'sublynk';
const PORTAL_CONFIGURATION_VERSION = 'subscriber-portal-v1';

const INVALID_LINK_MESSAGE =
  "Ce lien de gestion d'abonnement n'est pas valide.";

/** Statuses a buyer may still want to cancel or pay. */
const MANAGEABLE_STATUSES: SubscriptionStatus[] = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.PAST_DUE,
];

export type TelegramSubscriberSubscription = {
  planName: string;
  organizationName: string;
  status: SubscriptionStatus;
  manageUrl: string;
};

/**
 * Lets buyers manage their own subscription through the Stripe customer
 * portal of the creator's connected account (direct charges on Express
 * accounts: the Express dashboard gives creators no way to cancel them).
 */
@Injectable()
export class SubscriberPortalService {
  private readonly logger = new Logger(SubscriberPortalService.name);
  private readonly stripe: Stripe | null;
  /** Portal configuration id per connected account. */
  private readonly configurationIds = new Map<string, string>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    const apiKey = this.config.get<string>('STRIPE_SECRET_KEY');
    this.stripe = apiKey
      ? new Stripe(apiKey, { apiVersion: '2024-06-20' })
      : null;
  }

  /** Opens a portal session for the subscription the signed token names. */
  async openPortalSession(token: string): Promise<{ url: string }> {
    const secret = subscriberPortalSecret(this.config);
    const subscriptionId = secret
      ? verifySubscriberPortalToken(token, secret)
      : null;
    if (!subscriptionId) {
      throw new NotFoundException(INVALID_LINK_MESSAGE);
    }

    const subscription = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
      select: {
        externalId: true,
        externalCustomerId: true,
        organization: { select: { stripeAccountId: true } },
      },
    });
    const stripeAccount = subscription?.organization.stripeAccountId;
    if (
      !subscription?.externalId ||
      !stripeAccount ||
      !isStripeManagedSubscription(subscription, stripeAccount)
    ) {
      throw new NotFoundException(INVALID_LINK_MESSAGE);
    }

    if (!this.stripe) {
      throw new ServiceUnavailableException('Stripe is not configured');
    }

    try {
      // The first payment confirmation can be sent before
      // checkout.session.completed stores the Stripe customer id
      const customer =
        subscription.externalCustomerId ??
        (await this.stripeCustomerOf(subscription.externalId, stripeAccount));
      const configuration = await this.portalConfigurationId(stripeAccount);
      const session = await this.stripe.billingPortal.sessions.create(
        { customer, configuration },
        { stripeAccount },
      );
      return { url: session.url };
    } catch (error) {
      this.logger.error(
        `Could not open the customer portal for subscription ${subscriptionId} on ${stripeAccount}: ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException(
        "La page de gestion de l'abonnement est momentanément indisponible. Réessayez dans quelques minutes.",
      );
    }
  }

  /** Subscriptions a Telegram user can manage, for the bot /abonnement command. */
  async listForTelegramUser(
    telegramUserId: string,
  ): Promise<TelegramSubscriberSubscription[]> {
    const subscriptions = await this.prisma.subscription.findMany({
      where: {
        customer: { telegramUserId, deletedAt: null },
        status: { in: MANAGEABLE_STATUSES },
        externalId: { startsWith: 'sub_' },
      },
      select: {
        id: true,
        status: true,
        externalId: true,
        plan: { select: { name: true } },
        organization: { select: { name: true, stripeAccountId: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    return subscriptions.flatMap((subscription) => {
      if (
        !isStripeManagedSubscription(
          subscription,
          subscription.organization.stripeAccountId,
        )
      ) {
        return [];
      }
      const manageUrl = buildSubscriberPortalUrl(this.config, subscription.id);
      if (!manageUrl) {
        return [];
      }
      return [
        {
          planName: subscription.plan.name,
          organizationName: subscription.organization.name,
          status: subscription.status,
          manageUrl,
        },
      ];
    });
  }

  private async stripeCustomerOf(
    stripeSubscriptionId: string,
    stripeAccount: string,
  ): Promise<string> {
    const stripeSubscription = await (
      this.stripe as Stripe
    ).subscriptions.retrieve(stripeSubscriptionId, {}, { stripeAccount });
    return typeof stripeSubscription.customer === 'string'
      ? stripeSubscription.customer
      : stripeSubscription.customer.id;
  }

  /**
   * The connected account's portal configuration created by Sublynk: cancel
   * at the end of the paid period, card update and invoices; no plan change.
   */
  private async portalConfigurationId(stripeAccount: string): Promise<string> {
    const cached = this.configurationIds.get(stripeAccount);
    if (cached) {
      return cached;
    }

    const stripe = this.stripe as Stripe;
    const existing = await stripe.billingPortal.configurations.list(
      { active: true, limit: 100 },
      { stripeAccount },
    );
    let configuration = existing.data.find(
      (candidate) =>
        candidate.metadata?.[PORTAL_CONFIGURATION_METADATA_KEY] ===
        PORTAL_CONFIGURATION_VERSION,
    );

    if (!configuration) {
      configuration = await stripe.billingPortal.configurations.create(
        {
          business_profile: {
            headline: 'Gérez ou résiliez votre abonnement',
          },
          features: {
            subscription_cancel: { enabled: true, mode: 'at_period_end' },
            payment_method_update: { enabled: true },
            invoice_history: { enabled: true },
            customer_update: { enabled: false },
          },
          metadata: {
            [PORTAL_CONFIGURATION_METADATA_KEY]: PORTAL_CONFIGURATION_VERSION,
          },
        },
        {
          stripeAccount,
          idempotencyKey: `${PORTAL_CONFIGURATION_VERSION}-${stripeAccount}`,
        },
      );
      this.logger.log(
        `Created customer portal configuration ${configuration.id} on ${stripeAccount}`,
      );
    }

    this.configurationIds.set(stripeAccount, configuration.id);
    return configuration.id;
  }
}
