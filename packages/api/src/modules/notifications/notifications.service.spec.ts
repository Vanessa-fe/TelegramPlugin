import { ConfigService } from '@nestjs/config';
import * as Brevo from '@getbrevo/brevo';
import { NotificationsService } from './notifications.service';

describe('NotificationsService Brevo contact sync', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('upserts a verified user into the configured marketing list', async () => {
    const createContact = jest
      .spyOn(Brevo.ContactsApi.prototype, 'createContact')
      .mockResolvedValue({} as never);
    const config = {
      get: jest.fn((key: string) => {
        const values: Record<string, string> = {
          BREVO_API_KEY: 'test-api-key',
          BREVO_MARKETING_LIST_ID: '2',
          BREVO_FROM_EMAIL: 'hello@sublynk.test',
          BREVO_FROM_NAME: 'Sublynk',
        };
        return values[key];
      }),
    } as unknown as ConfigService;
    const service = new NotificationsService(config, {} as never);
    service.onModuleInit();

    await service.syncBrevoContact({
      userId: 'user-1',
      email: ' Creator@Example.com ',
      firstName: 'New',
      lastName: 'Creator',
    });

    expect(createContact).toHaveBeenCalledTimes(1);
    expect(createContact).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'creator@example.com',
        extId: 'user-1',
        attributes: {
          PRENOM: 'New',
          NOM: 'Creator',
        },
        listIds: [2],
        updateEnabled: true,
      }),
    );
  });
});

describe('NotificationsService subscriber portal link', () => {
  const config = {
    get: jest.fn(
      (key: string) =>
        ({
          TELEGRAM_BOT_TOKEN: 'bot-token',
          JWT_ACCESS_SECRET: 'test-secret',
          FRONTEND_URL: 'https://sublynk.test',
        })[key],
    ),
  } as unknown as ConfigService;

  function serviceFor(subscription: unknown) {
    const prisma = {
      customer: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'customer-1',
          email: 'buyer@example.com',
          telegramUserId: '42',
        }),
      },
      subscription: { findUnique: jest.fn().mockResolvedValue(subscription) },
    };
    const service = new NotificationsService(config, prisma as never);
    const sendEmail = jest
      .spyOn(service as any, 'sendEmail')
      .mockResolvedValue(undefined);
    const sendTelegram = jest
      .spyOn(service as any, 'sendTelegram')
      .mockResolvedValue(undefined);
    return { service, sendEmail, sendTelegram };
  }

  const subscriptionId = '0b6f3a2e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';

  it('adds the manage link to the payment confirmation of a Stripe subscription', async () => {
    const { service, sendEmail, sendTelegram } = serviceFor({
      externalId: 'sub_123',
      organization: { stripeAccountId: 'acct_123' },
    });

    await service.sendPaymentConfirmation(
      'customer-1',
      subscriptionId,
      1900,
      'eur',
      'Privé Mensuel',
    );

    const link = `https://sublynk.test/abonnement/${subscriptionId}.`;
    expect(sendEmail.mock.calls[0][2]).toContain(link);
    expect(sendEmail.mock.calls[0][2]).toContain(
      'Gérer ou résilier mon abonnement',
    );
    expect(sendTelegram.mock.calls[0][1]).toContain(link);
  });

  it('adds the manage link to the payment failure message', async () => {
    const { service, sendTelegram } = serviceFor({
      externalId: 'sub_123',
      organization: { stripeAccountId: 'acct_123' },
    });

    await service.sendPaymentFailed('customer-1', subscriptionId, 'Échec');

    expect(sendTelegram.mock.calls[0][1]).toContain(
      'Mettre à jour ma carte ou résilier',
    );
  });

  it('adds no link for a payment that is not a Stripe subscription', async () => {
    const { service, sendEmail, sendTelegram } = serviceFor({
      externalId: null,
      organization: { stripeAccountId: 'acct_123' },
    });

    await service.sendPaymentConfirmation(
      'customer-1',
      subscriptionId,
      1900,
      'eur',
      'Accès à vie',
    );

    expect(sendEmail.mock.calls[0][2]).not.toContain('/abonnement/');
    expect(sendTelegram.mock.calls[0][1]).not.toContain('/abonnement/');
  });
});
