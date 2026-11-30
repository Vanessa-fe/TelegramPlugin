import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SubscriptionStatus } from '@prisma/client';
import { signSubscriberPortalToken } from '../../common/subscriber-portal-link';
import type { PrismaService } from '../../prisma/prisma.service';
import { SubscriberPortalService } from './subscriber-portal.service';

const SUBSCRIPTION_ID = '0b6f3a2e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';
const SECRET = 'test-secret';

describe('SubscriberPortalService', () => {
  const config = {
    get: jest.fn(
      (key: string) =>
        ({
          STRIPE_SECRET_KEY: 'sk_test_123',
          JWT_ACCESS_SECRET: SECRET,
          FRONTEND_URL: 'https://sublynk.test',
        })[key],
    ),
  } as unknown as ConfigService;

  const prisma = {
    subscription: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
  };

  const stripe = {
    billingPortal: {
      configurations: { list: jest.fn(), create: jest.fn() },
      sessions: { create: jest.fn() },
    },
    subscriptions: { retrieve: jest.fn() },
  };

  let service: SubscriberPortalService;
  const validToken = signSubscriberPortalToken(SUBSCRIPTION_ID, SECRET);

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SubscriberPortalService(
      config,
      prisma as unknown as PrismaService,
    );
    (service as unknown as { stripe: typeof stripe }).stripe = stripe;
    prisma.subscription.findUnique.mockResolvedValue({
      externalId: 'sub_123',
      externalCustomerId: 'cus_123',
      organization: { stripeAccountId: 'acct_123' },
    });
    stripe.billingPortal.configurations.list.mockResolvedValue({ data: [] });
    stripe.billingPortal.configurations.create.mockResolvedValue({
      id: 'bpc_new',
    });
    stripe.billingPortal.sessions.create.mockResolvedValue({
      url: 'https://billing.stripe.test/session',
    });
  });

  describe('openPortalSession', () => {
    it('opens the portal of the creator account with a cancel-at-period-end configuration', async () => {
      await expect(service.openPortalSession(validToken)).resolves.toEqual({
        url: 'https://billing.stripe.test/session',
      });

      const [params, options] = stripe.billingPortal.configurations.create.mock
        .calls[0] as [
        {
          features: Record<string, unknown>;
          metadata: Record<string, string>;
        },
        { stripeAccount: string },
      ];
      expect(params.features.subscription_cancel).toEqual({
        enabled: true,
        mode: 'at_period_end',
      });
      expect(params.features.payment_method_update).toEqual({ enabled: true });
      expect(params.metadata).toEqual({ sublynk: 'subscriber-portal-v1' });
      expect(options.stripeAccount).toBe('acct_123');
      expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith(
        { customer: 'cus_123', configuration: 'bpc_new' },
        { stripeAccount: 'acct_123' },
      );
    });

    it('reuses the configuration Sublynk already created on the account', async () => {
      stripe.billingPortal.configurations.list.mockResolvedValue({
        data: [
          { id: 'bpc_other', metadata: {} },
          { id: 'bpc_sublynk', metadata: { sublynk: 'subscriber-portal-v1' } },
        ],
      });

      await service.openPortalSession(validToken);
      await service.openPortalSession(validToken);

      expect(stripe.billingPortal.configurations.create).not.toHaveBeenCalled();
      // Cached after the first lookup
      expect(stripe.billingPortal.configurations.list).toHaveBeenCalledTimes(1);
      expect(stripe.billingPortal.sessions.create).toHaveBeenLastCalledWith(
        { customer: 'cus_123', configuration: 'bpc_sublynk' },
        { stripeAccount: 'acct_123' },
      );
    });

    it('reads the customer from Stripe when it is not stored yet', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        externalId: 'sub_123',
        externalCustomerId: null,
        organization: { stripeAccountId: 'acct_123' },
      });
      stripe.subscriptions.retrieve.mockResolvedValue({ customer: 'cus_live' });

      await service.openPortalSession(validToken);

      expect(stripe.subscriptions.retrieve).toHaveBeenCalledWith(
        'sub_123',
        {},
        { stripeAccount: 'acct_123' },
      );
      expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({ customer: 'cus_live' }),
        { stripeAccount: 'acct_123' },
      );
    });

    it('rejects a forged token without touching the database', async () => {
      await expect(
        service.openPortalSession(`${SUBSCRIPTION_ID}.forged`),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.subscription.findUnique).not.toHaveBeenCalled();
    });

    it('rejects a subscription that is not a Stripe subscription', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        externalId: null,
        externalCustomerId: null,
        organization: { stripeAccountId: 'acct_123' },
      });

      await expect(
        service.openPortalSession(validToken),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
    });

    it('reports Stripe failures as temporarily unavailable', async () => {
      stripe.billingPortal.sessions.create.mockRejectedValue(
        new Error('No such customer'),
      );

      await expect(
        service.openPortalSession(validToken),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('listForTelegramUser', () => {
    it('lists the Stripe subscriptions of the Telegram user with their manage link', async () => {
      prisma.subscription.findMany.mockResolvedValue([
        {
          id: SUBSCRIPTION_ID,
          status: SubscriptionStatus.ACTIVE,
          externalId: 'sub_123',
          plan: { name: 'Privé Mensuel' },
          organization: { name: 'Creator', stripeAccountId: 'acct_123' },
        },
        {
          id: '1b6f3a2e-1c4d-4e5f-8a9b-0c1d2e3f4a5b',
          status: SubscriptionStatus.ACTIVE,
          externalId: 'sub_456',
          plan: { name: 'Orphan' },
          organization: { name: 'Disconnected', stripeAccountId: null },
        },
      ]);

      await expect(service.listForTelegramUser('42')).resolves.toEqual([
        {
          planName: 'Privé Mensuel',
          organizationName: 'Creator',
          status: SubscriptionStatus.ACTIVE,
          manageUrl: `https://sublynk.test/abonnement/${validToken}`,
        },
      ]);
      const [query] = prisma.subscription.findMany.mock.calls[0] as [
        { where: { customer: unknown } },
      ];
      expect(query.where.customer).toEqual({
        telegramUserId: '42',
        deletedAt: null,
      });
    });
  });
});
