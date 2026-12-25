/**
 * Sends the platform's emails, filled with fake data, to one address: to check
 * the sender, the layout and the wording without creating accounts or paying.
 * Nothing is read from or written to the database (buyer emails go to a fake
 * customer), and the admin and contact emails go to --to as well.
 *
 * Locally (reads .env.local / .env like the API):
 *   pnpm --filter api email:test --to moi@exemple.fr
 * In the API container, so the deployed variables are used:
 *   node packages/api/dist/scripts/send-test-emails.js --to moi@exemple.fr
 *
 * Options:
 *   --only admin-new-user,payment-success   send only these emails
 *   --list                                  list the emails and exit
 *
 * Without BREVO_API_KEY the emails are only logged.
 */
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { config as loadEnvFile } from 'dotenv';
import { resolveEnvFiles } from '../src/common/env-files';
import { dropUnresolvedEnvReferences } from '../src/common/env-references';
import { ContactService } from '../src/modules/contact/contact.service';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const logger = new Logger('EmailTest');

interface Context {
  to: string;
  appUrl: string;
  notifications: NotificationsService;
  contact: ContactService;
}

interface TestEmail {
  name: string;
  description: string;
  send: (ctx: Context) => Promise<void>;
}

const CUSTOMER_ID = 'test-customer';
const SUBSCRIPTION_ID = 'test-subscription';
const ORGANIZATION = 'Studio Test';

const TEST_EMAILS: TestEmail[] = [
  // Creator account
  {
    name: 'verify-email',
    description: 'Confirmation de l’adresse email à l’inscription',
    send: ({ notifications, to, appUrl }) =>
      notifications.sendEmailVerificationEmail(
        to,
        `${appUrl}/verify-email?token=test`,
        'Camille',
      ),
  },
  {
    name: 'password-reset',
    description: 'Réinitialisation du mot de passe',
    send: ({ notifications, to, appUrl }) =>
      notifications.sendPasswordResetEmail(
        to,
        `${appUrl}/reset-password?token=test`,
        'Camille',
      ),
  },
  {
    name: 'account-exists',
    description: 'Inscription avec une adresse déjà utilisée',
    send: ({ notifications, to, appUrl }) =>
      notifications.sendAccountAlreadyExistsEmail(
        to,
        `${appUrl}/login`,
        `${appUrl}/forgot-password`,
      ),
  },
  {
    name: 'team-invite',
    description: 'Invitation dans l’équipe d’un créateur',
    send: ({ notifications, to, appUrl }) =>
      notifications.sendTeamInviteEmail(
        to,
        ORGANIZATION,
        `${appUrl}/team/accept?token=test`,
        'ORG_ADMIN',
      ),
  },
  {
    name: 'vip-invitation',
    description: 'Invitation VIP avec essai gratuit',
    send: ({ notifications, to, appUrl }) =>
      notifications.sendVipInvitationEmail({
        to,
        activationLink: `${appUrl}/vip/activate?token=test`,
        planName: 'Growth',
        trialDays: 30,
        notes: 'Message de test',
      }),
  },
  {
    name: 'vip-report',
    description: 'Rapport mensuel VIP',
    send: ({ notifications, to }) =>
      notifications.sendVipReportEmail({
        to,
        organizationName: ORGANIZATION,
        channelsCount: 3,
        customersCount: 42,
        salesGenerated: 125000,
        offersCreated: 5,
      }),
  },
  {
    name: 'loyalty-reward',
    description: 'Récompense de fidélité',
    send: ({ notifications, to }) =>
      notifications.sendLoyaltyRewardEmail({
        to,
        organizationName: ORGANIZATION,
        tier: 'gold',
      }),
  },
  {
    name: 'platform-payment-warning',
    description: 'Paiement de l’abonnement Sublynk en échec',
    send: ({ notifications, to, appUrl }) =>
      notifications.sendPlatformPaymentWarningEmail({
        to,
        organizationName: ORGANIZATION,
        daysRemaining: 3,
        billingPortalUrl: `${appUrl}/dashboard/billing`,
      }),
  },
  {
    name: 'platform-suspension',
    description: 'Compte créateur suspendu',
    send: ({ notifications, to }) =>
      notifications.sendPlatformSuspensionEmail({
        to,
        organizationName: ORGANIZATION,
        reason: 'Paiement non régularisé (test)',
      }),
  },
  {
    name: 'ticket-reply',
    description: 'Réponse du support à un ticket',
    send: ({ notifications, to }) =>
      notifications.sendTicketReplyNotification({
        to,
        ticketId: 'test-ticket',
        subject: 'Question sur mes paiements',
        message: 'Bonjour, voici la réponse du support (test).',
      }),
  },

  // Buyers
  {
    name: 'payment-success',
    description: 'Paiement confirmé (acheteur)',
    send: ({ notifications }) =>
      notifications.sendPaymentConfirmation(
        CUSTOMER_ID,
        SUBSCRIPTION_ID,
        1990,
        'eur',
        'Accès VIP mensuel',
      ),
  },
  {
    name: 'payment-failed',
    description: 'Échec du paiement (acheteur)',
    send: ({ notifications }) =>
      notifications.sendPaymentFailed(
        CUSTOMER_ID,
        SUBSCRIPTION_ID,
        'Carte refusée (test)',
      ),
  },
  {
    name: 'subscription-canceled',
    description: 'Abonnement résilié (acheteur)',
    send: ({ notifications }) =>
      notifications.sendSubscriptionCanceled(CUSTOMER_ID, 'Accès VIP mensuel'),
  },
  {
    name: 'access-revoked',
    description: 'Accès au channel retiré (acheteur)',
    send: ({ notifications }) =>
      notifications.sendAccessRevoked(
        CUSTOMER_ID,
        'Channel Test',
        'Abonnement expiré (test)',
      ),
  },

  // Sublynk admin (sent to --to instead of ADMIN_NOTIFICATION_EMAIL)
  {
    name: 'admin-new-user',
    description: 'Admin : nouvel utilisateur inscrit',
    send: ({ notifications }) =>
      notifications.sendAdminNewUserNotification({
        email: 'nouveau.createur@example.com',
        firstName: 'Camille',
        lastName: 'Test',
        method: 'email',
        planName: 'growth',
        planStatus: 'trialing',
      }),
  },
  {
    name: 'admin-new-subscription',
    description: 'Admin : nouvel abonnement créateur',
    send: ({ notifications }) =>
      notifications.sendAdminNewSubscriptionNotification({
        organizationName: ORGANIZATION,
        organizationEmail: 'nouveau.createur@example.com',
        planName: 'growth',
        amount: 2900,
        currency: 'eur',
        isTrialing: false,
      }),
  },
  {
    name: 'admin-ticket',
    description: 'Admin : nouveau ticket support',
    send: ({ notifications }) =>
      notifications.sendAdminTicketNotification({
        ticketId: 'test-ticket',
        subject: 'Question sur mes paiements',
        priority: 'NORMAL',
        organizationName: ORGANIZATION,
        authorEmail: 'nouveau.createur@example.com',
        message: 'Bonjour, ceci est un ticket de test.',
        isNewTicket: true,
      }),
  },
  {
    name: 'admin-weekly-recap',
    description: 'Admin : récap hebdomadaire',
    send: ({ notifications }) => {
      const periodEnd = new Date();
      const periodStart = new Date(periodEnd.getTime() - 7 * 86_400_000);
      return notifications.sendAdminWeeklyRecapEmail({
        periodStart,
        periodEnd,
        newSubscribers: [
          { organizationName: ORGANIZATION, planName: 'growth' },
        ],
        paymentFailures: [],
        cancellations: [],
        suspensions: [],
        activeSubscriptions: 12,
      });
    },
  },
  {
    name: 'contact',
    description: 'Message du formulaire de contact',
    send: ({ contact }) =>
      contact.sendContactMessage({
        name: 'Camille Test',
        email: 'visiteur@example.com',
        subject: 'Message de test',
        message: 'Bonjour, ceci est un message de test du formulaire.',
      }),
  },
];

function parseArgs(argv: string[]): {
  to?: string;
  only?: string[];
  list: boolean;
} {
  const valueOf = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const only = valueOf('--only');
  return {
    to: valueOf('--to')?.trim(),
    only: only
      ?.split(',')
      .map((name) => name.trim())
      .filter(Boolean),
    list: argv.includes('--list'),
  };
}

/**
 * Buyer emails look the customer up: this one answers with a fake customer
 * whose email is --to. No subscription is found, so the "manage my
 * subscription" link is left out.
 */
function fakePrisma(to: string): PrismaService {
  return {
    customer: {
      findUnique: () =>
        Promise.resolve({
          id: CUSTOMER_ID,
          email: to,
          telegramUserId: null,
          discordUserId: null,
          organization: { name: ORGANIZATION },
        }),
    },
    subscription: { findUnique: () => Promise.resolve(null) },
  } as unknown as PrismaService;
}

async function main(): Promise<void> {
  // Without Brevo the services log each body at debug level: too noisy here.
  Logger.overrideLogger(['log', 'warn', 'error']);
  const args = parseArgs(process.argv.slice(2));

  if (args.list) {
    for (const email of TEST_EMAILS) {
      console.log(`${email.name.padEnd(26)} ${email.description}`);
    }
    return;
  }

  if (!args.to || !args.to.includes('@')) {
    console.error(
      'Adresse manquante : --to moi@exemple.fr (--list pour voir les emails)',
    );
    process.exitCode = 1;
    return;
  }

  const unknown = (args.only ?? []).filter(
    (name) => !TEST_EMAILS.some((email) => email.name === name),
  );
  if (unknown.length > 0) {
    console.error(
      `Email inconnu : ${unknown.join(', ')} (--list pour voir les emails)`,
    );
    process.exitCode = 1;
    return;
  }
  const selected = args.only
    ? TEST_EMAILS.filter((email) => args.only?.includes(email.name))
    : TEST_EMAILS;

  // Same variables as the API: env files never override what is already set.
  for (const path of resolveEnvFiles()) {
    loadEnvFile({ path });
  }
  const unresolved = dropUnresolvedEnvReferences();
  if (unresolved.length > 0) {
    logger.warn(
      `Unresolved {{...}} references ignored (check the shared variables in Coolify): ${unresolved.join(', ')}`,
    );
  }
  // Admin and contact emails go to the test address too.
  process.env.ADMIN_NOTIFICATION_EMAIL = args.to;
  process.env.CONTACT_TO_EMAIL = args.to;

  const config = new ConfigService();
  const notifications = new NotificationsService(config, fakePrisma(args.to));
  notifications.onModuleInit();
  const contact = new ContactService(config);

  logger.log(
    `Sender: ${process.env.BREVO_FROM_NAME || 'Sublynk'} <${process.env.BREVO_FROM_EMAIL || 'noreply@example.com'}>`,
  );
  logger.log(`Sending ${selected.length} email(s) to ${args.to}`);

  const ctx: Context = {
    to: args.to,
    appUrl: (process.env.FRONTEND_URL || 'https://sublynk.fr').replace(
      /\/+$/,
      '',
    ),
    notifications,
    contact,
  };

  let failed = 0;
  for (const email of selected) {
    try {
      logger.log(`→ ${email.name}: ${email.description}`);
      await email.send(ctx);
    } catch (error) {
      failed += 1;
      logger.error(`${email.name} failed: ${(error as Error).message}`);
    }
  }

  if (failed > 0) {
    process.exitCode = 1;
  }
  logger.log('Done. A Brevo rejection shows above as "Failed to send email".');
}

main().catch((error) => {
  console.error('Email test failed:', error);
  process.exitCode = 1;
});
