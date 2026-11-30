import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as Brevo from '@getbrevo/brevo';
import type { UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  buildSubscriberPortalUrl,
  isStripeManagedSubscription,
} from '../../common/subscriber-portal-link';

export interface NotificationPayload {
  customerId: string;
  subscriptionId?: string;
  type: NotificationType;
  data?: Record<string, unknown>;
}

export enum NotificationType {
  // Payment notifications
  PAYMENT_SUCCESS = 'payment_success',
  PAYMENT_FAILED = 'payment_failed',
  SUBSCRIPTION_RENEWED = 'subscription_renewed',
  SUBSCRIPTION_CANCELED = 'subscription_canceled',
  REFUND_PROCESSED = 'refund_processed',

  // Access notifications
  CHANNEL_ACCESS_GRANTED = 'channel_access_granted',
  CHANNEL_ACCESS_REVOKED = 'channel_access_revoked',
  INVITE_LINK_SENT = 'invite_link_sent',

  // Reminder notifications
  SUBSCRIPTION_EXPIRING = 'subscription_expiring',
  PAYMENT_REMINDER = 'payment_reminder',
}

interface NotificationTemplate {
  subject: string;
  emailBody: string;
  telegramMessage: string;
  discordMessage: string;
}

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly telegramBotToken: string | undefined;
  private readonly discordBotToken: string | undefined;
  private readonly brevoEnabled: boolean;
  private readonly brevoFromEmail: string;
  private readonly brevoFromName: string;
  private readonly brevoMarketingListId: number | null;
  private readonly adminEmail: string | undefined;
  private brevoApi: Brevo.TransactionalEmailsApi | null = null;
  private brevoContactsApi: Brevo.ContactsApi | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.telegramBotToken = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    this.discordBotToken = this.config.get<string>('DISCORD_BOT_TOKEN');
    this.brevoFromEmail =
      this.config.get<string>('BREVO_FROM_EMAIL') || 'noreply@example.com';
    this.brevoFromName =
      this.config.get<string>('BREVO_FROM_NAME') || 'Telegram Plugin';
    const marketingListId = Number(
      this.config.get<string>('BREVO_MARKETING_LIST_ID'),
    );
    this.brevoMarketingListId =
      Number.isInteger(marketingListId) && marketingListId > 0
        ? marketingListId
        : null;

    // Check if Brevo is configured
    const brevoApiKey = this.config.get<string>('BREVO_API_KEY');
    this.brevoEnabled = !!brevoApiKey;

    // Admin email for notifications
    this.adminEmail = this.config.get<string>('ADMIN_NOTIFICATION_EMAIL');
  }

  onModuleInit() {
    if (this.brevoEnabled) {
      this.brevoApi = new Brevo.TransactionalEmailsApi();
      this.brevoApi.setApiKey(
        Brevo.TransactionalEmailsApiApiKeys.apiKey,
        this.config.get<string>('BREVO_API_KEY') || '',
      );
      this.brevoContactsApi = new Brevo.ContactsApi();
      this.brevoContactsApi.setApiKey(
        Brevo.ContactsApiApiKeys.apiKey,
        this.config.get<string>('BREVO_API_KEY') || '',
      );
      this.logger.log('Brevo email service initialized');
      if (!this.brevoMarketingListId) {
        this.logger.warn(
          'BREVO_MARKETING_LIST_ID is not configured - contact sync disabled',
        );
      }
    } else {
      this.logger.warn('Brevo not configured - emails will be logged only');
    }
  }

  async sendNotification(payload: NotificationPayload): Promise<void> {
    const customer = await this.prisma.customer.findUnique({
      where: { id: payload.customerId },
      include: {
        organization: true,
      },
    });

    if (!customer) {
      this.logger.warn(
        `Customer ${payload.customerId} not found for notification`,
      );
      return;
    }

    const template = this.getTemplate(payload.type, payload.data);

    // Send email notification if customer has email
    if (customer.email) {
      await this.sendEmail(
        customer.email,
        template.subject,
        template.emailBody,
      );
    }

    // Send Telegram notification if customer has telegramUserId
    if (customer.telegramUserId && this.telegramBotToken) {
      await this.sendTelegram(
        customer.telegramUserId,
        template.telegramMessage,
      );
    }

    // Send Discord notification if customer has discordUserId
    if (customer.discordUserId && this.discordBotToken) {
      await this.sendDiscord(customer.discordUserId, template.discordMessage);
    }

    // Log the notification
    this.logger.log(
      `Notification sent: ${payload.type} to customer ${customer.id}`,
    );
  }

  async sendChannelInvite(
    customerId: string,
    channelTitle: string,
    inviteLink: string,
  ): Promise<void> {
    await this.sendNotification({
      customerId,
      type: NotificationType.INVITE_LINK_SENT,
      data: {
        channelTitle,
        inviteLink,
      },
    });
  }

  async sendPaymentConfirmation(
    customerId: string,
    subscriptionId: string,
    amount: number,
    currency: string,
    planName: string,
  ): Promise<void> {
    await this.sendNotification({
      customerId,
      subscriptionId,
      type: NotificationType.PAYMENT_SUCCESS,
      data: {
        amount,
        currency,
        planName,
        formattedAmount: this.formatAmount(amount, currency),
        manageUrl: await this.subscriberPortalUrlFor(subscriptionId),
      },
    });
  }

  async sendPaymentFailed(
    customerId: string,
    subscriptionId: string,
    reason: string,
  ): Promise<void> {
    await this.sendNotification({
      customerId,
      subscriptionId,
      type: NotificationType.PAYMENT_FAILED,
      data: {
        reason,
        manageUrl: await this.subscriberPortalUrlFor(subscriptionId),
      },
    });
  }

  /**
   * "Gérer ou résilier mon abonnement" link (Stripe customer portal), for
   * recurring Stripe subscriptions only. A missing link never blocks the
   * notification.
   */
  private async subscriberPortalUrlFor(
    subscriptionId: string,
  ): Promise<string | null> {
    try {
      const subscription = await this.prisma.subscription.findUnique({
        where: { id: subscriptionId },
        select: {
          externalId: true,
          organization: { select: { stripeAccountId: true } },
        },
      });
      if (
        !subscription ||
        !isStripeManagedSubscription(
          subscription,
          subscription.organization.stripeAccountId,
        )
      ) {
        return null;
      }
      return buildSubscriberPortalUrl(this.config, subscriptionId);
    } catch (error) {
      this.logger.warn(
        `Could not build the subscriber portal link for subscription ${subscriptionId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  async sendAccessGranted(
    customerId: string,
    channelTitle: string,
    inviteLink?: string,
  ): Promise<void> {
    await this.sendNotification({
      customerId,
      type: NotificationType.CHANNEL_ACCESS_GRANTED,
      data: {
        channelTitle,
        inviteLink,
      },
    });
  }

  async sendAccessRevoked(
    customerId: string,
    channelTitle: string,
    reason: string,
  ): Promise<void> {
    await this.sendNotification({
      customerId,
      type: NotificationType.CHANNEL_ACCESS_REVOKED,
      data: {
        channelTitle,
        reason,
      },
    });
  }

  async sendSubscriptionCanceled(
    customerId: string,
    planName: string,
  ): Promise<void> {
    await this.sendNotification({
      customerId,
      type: NotificationType.SUBSCRIPTION_CANCELED,
      data: {
        planName,
      },
    });
  }

  async sendSubscriptionRenewed(
    customerId: string,
    planName: string,
    nextBillingDate: Date,
  ): Promise<void> {
    await this.sendNotification({
      customerId,
      type: NotificationType.SUBSCRIPTION_RENEWED,
      data: {
        planName,
        nextBillingDate: nextBillingDate.toLocaleDateString('fr-FR'),
      },
    });
  }

  async sendPasswordResetEmail(
    to: string,
    resetLink: string,
    firstName?: string,
  ): Promise<void> {
    const subject = 'Réinitialisation de votre mot de passe';
    const greeting = firstName ? `Bonjour ${firstName},` : 'Bonjour,';
    const body = `
      <h1>Réinitialiser votre mot de passe</h1>
      <p>${greeting}</p>
      <p>Vous avez demandé la réinitialisation de votre mot de passe.</p>
      <p><a href="${resetLink}">Réinitialiser mon mot de passe</a></p>
      <p>Ce lien expirera bientôt.</p>
    `;

    await this.sendEmail(to, subject, body);
  }

  async sendEmailVerificationEmail(
    to: string,
    verificationLink: string,
    firstName?: string,
  ): Promise<void> {
    const subject = 'Confirmez votre adresse email';
    const greeting = firstName ? `Bonjour ${firstName},` : 'Bonjour,';
    const body = `
      <h1>Vérifiez votre adresse email</h1>
      <p>${greeting}</p>
      <p>Merci pour votre inscription. Cliquez sur le lien ci-dessous pour activer votre compte.</p>
      <p><a href="${verificationLink}">Vérifier mon email</a></p>
      <p>Ce lien expirera bientôt.</p>
    `;

    await this.sendEmail(to, subject, body);
  }

  async syncBrevoContact(data: {
    userId: string;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
  }): Promise<void> {
    if (!this.brevoContactsApi || !this.brevoMarketingListId) {
      return;
    }

    try {
      const contact = new Brevo.CreateContact();
      contact.email = data.email.trim().toLowerCase();
      contact.extId = data.userId;
      // The Sublynk Brevo account is French: its name attributes are PRENOM
      // and NOM. Brevo silently ignores attributes that don't exist.
      contact.attributes = {
        ...(data.firstName ? { PRENOM: data.firstName } : {}),
        ...(data.lastName ? { NOM: data.lastName } : {}),
      };
      contact.listIds = [this.brevoMarketingListId];
      contact.updateEnabled = true;

      await this.brevoContactsApi.createContact(contact);
      this.logger.log(`Brevo contact synchronized for user ${data.userId}`);
    } catch (error) {
      const message =
        (error as { body?: { message?: string } }).body?.message ??
        (error as Error).message;
      this.logger.error(
        `Failed to synchronize Brevo contact for user ${data.userId}: ${message}`,
      );
    }
  }

  async sendAccountAlreadyExistsEmail(
    to: string,
    loginLink: string,
    resetPasswordLink: string,
  ): Promise<void> {
    const subject = 'Tentative de création de compte';
    const body = `
      <h1>Tentative de création de compte</h1>
      <p>Bonjour,</p>
      <p>Quelqu'un a essayé de créer un compte avec votre adresse email. Si c'était vous, sachez qu'un compte existe déjà avec cette adresse.</p>
      <p>Vous pouvez :</p>
      <ul>
        <li><a href="${loginLink}">Vous connecter à votre compte existant</a></li>
        <li><a href="${resetPasswordLink}">Réinitialiser votre mot de passe</a> si vous l'avez oublié</li>
      </ul>
      <p>Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet email.</p>
    `;

    await this.sendEmail(to, subject, body);
  }

  async sendTeamInviteEmail(
    to: string,
    organizationName: string,
    inviteLink: string,
    role: UserRole,
  ): Promise<void> {
    const roleLabels: Record<UserRole, string> = {
      SUPERADMIN: 'Super Admin',
      ORG_ADMIN: 'Admin organisation',
      SUPPORT: 'Support',
      VIEWER: 'Lecture seule',
    };

    const subject = `Invitation à rejoindre ${organizationName} sur Sublynk`;
    const body = `
      <h1>Invitation d'équipe</h1>
      <p>Vous avez été invité(e) à rejoindre <strong>${organizationName}</strong>.</p>
      <p>Rôle attribué : <strong>${roleLabels[role]}</strong></p>
      <p><a href="${inviteLink}">Accepter l'invitation</a></p>
      <p>Ce lien est valable pendant 7 jours.</p>
    `;

    await this.sendEmail(to, subject, body);
  }

  /**
   * Send VIP invitation email with special trial offer
   */
  async sendVipInvitationEmail(data: {
    to: string;
    activationLink: string;
    planName: string;
    trialDays: number;
    notes?: string;
  }): Promise<void> {
    const subject = `🎁 Invitation VIP - ${data.trialDays} jours d'essai gratuit sur Sublynk`;
    const body = `
      <h1>🎁 Vous êtes invité(e) en VIP !</h1>
      <p>Bonjour,</p>
      <p>Vous avez été sélectionné(e) pour bénéficier d'un accès privilégié à <strong>Sublynk</strong>, la plateforme de monétisation de communautés Telegram.</p>

      <h2>Votre offre exclusive</h2>
      <ul>
        <li><strong>Plan :</strong> ${data.planName}</li>
        <li><strong>Durée d'essai :</strong> ${data.trialDays} jours gratuits</li>
        <li><strong>Aucune carte bancaire requise</strong> pour commencer</li>
      </ul>

      ${data.notes ? `<p><em>Message personnalisé : ${data.notes}</em></p>` : ''}

      <p style="margin: 30px 0;">
        <a href="${data.activationLink}" style="background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Activer mon essai gratuit
        </a>
      </p>

      <h2>Pourquoi Sublynk ?</h2>
      <ul>
        <li>✅ Vendez l'accès à vos channels Telegram en quelques clics</li>
        <li>✅ Gestion automatique des membres et des paiements</li>
        <li>✅ Tableau de bord complet avec analytics</li>
        <li>✅ Support réactif et communauté active</li>
      </ul>

      <p>Cette invitation est personnelle et liée à votre adresse email.</p>
      <p>À très bientôt sur Sublynk ! 🚀</p>
    `;

    await this.sendEmail(data.to, subject, body);
    this.logger.log(`VIP invitation email sent to ${data.to}`);
  }

  /**
   * Send notification to admin when a new platform subscription is created
   */
  async sendAdminNewSubscriptionNotification(data: {
    organizationName: string;
    organizationEmail: string;
    planName: string;
    amount: number;
    currency: string;
    isTrialing: boolean;
  }): Promise<void> {
    if (!this.adminEmail) {
      this.logger.debug(
        'No ADMIN_NOTIFICATION_EMAIL configured, skipping admin notification',
      );
      return;
    }

    const formattedAmount = this.formatAmount(data.amount, data.currency);
    const status = data.isTrialing ? '🎁 Essai gratuit' : '💰 Abonnement actif';

    const subject = `🎉 Nouveau client Sublynk : ${data.organizationName}`;
    const body = `
      <h1>🎉 Nouveau client !</h1>
      <p>Une nouvelle organisation vient de s'abonner à Sublynk.</p>

      <h2>Détails</h2>
      <ul>
        <li><strong>Organisation :</strong> ${data.organizationName}</li>
        <li><strong>Email :</strong> ${data.organizationEmail}</li>
        <li><strong>Plan :</strong> ${data.planName}</li>
        <li><strong>Montant :</strong> ${formattedAmount}/mois</li>
        <li><strong>Statut :</strong> ${status}</li>
      </ul>

      <p><em>Ce client a été ajouté automatiquement à ta liste dans le dashboard.</em></p>
    `;

    await this.sendEmail(this.adminEmail, subject, body);
    this.logger.log(
      `Admin notification sent for new subscription: ${data.organizationName}`,
    );
  }

  /**
   * Send notification to admin when a new user registers
   */
  async sendAdminNewUserNotification(data: {
    email: string;
    firstName?: string;
    lastName?: string;
    method: 'email' | 'google';
    planName?: string;
    planStatus?: 'active' | 'trialing' | 'pending';
  }): Promise<void> {
    if (!this.adminEmail) {
      this.logger.debug(
        'No ADMIN_NOTIFICATION_EMAIL configured, skipping admin notification',
      );
      return;
    }

    const fullName = this.escapeHtml(
      [data.firstName, data.lastName].filter(Boolean).join(' ') ||
        'Non renseigné',
    );
    const email = this.escapeHtml(data.email);
    const methodLabel =
      data.method === 'google' ? '🔵 Google OAuth' : '📧 Email/Mot de passe';
    const planName = data.planName
      ? data.planName.charAt(0).toUpperCase() + data.planName.slice(1)
      : 'Aucun plan choisi';
    const planStatusLabels = {
      active: '✅ Actif',
      trialing: '🎁 Essai actif',
      pending: '⏳ Sélectionné, paiement à finaliser',
    } as const;
    const planStatus = data.planStatus
      ? planStatusLabels[data.planStatus]
      : '—';

    const subject = `👤 Nouvel utilisateur${data.planName ? ` — ${planName}` : ''} : ${data.email}`;
    const body = `
      <h1>👤 Nouvel utilisateur inscrit</h1>

      <h2>Détails</h2>
      <ul>
        <li><strong>Email :</strong> ${email}</li>
        <li><strong>Nom :</strong> ${fullName}</li>
        <li><strong>Méthode :</strong> ${methodLabel}</li>
        <li><strong>Plan :</strong> ${planName}</li>
        <li><strong>Statut du plan :</strong> ${planStatus}</li>
      </ul>

      <p><em>L'alerte est envoyée après la validation du compte.</em></p>
    `;

    await this.sendEmail(this.adminEmail, subject, body);
    this.logger.log(`Admin notification sent for new user: ${data.email}`);
  }

  /**
   * Notify admin when a creator opens a support ticket or replies to one
   */
  async sendAdminTicketNotification(data: {
    ticketId: string;
    subject: string;
    priority: string;
    organizationName: string;
    authorEmail: string;
    message: string;
    isNewTicket: boolean;
  }): Promise<void> {
    if (!this.adminEmail) {
      this.logger.warn(
        'No ADMIN_NOTIFICATION_EMAIL configured, skipping ticket notification',
      );
      return;
    }

    const ticketUrl = this.buildFrontendUrl(`/admin/tickets/${data.ticketId}`);
    const shortId = data.ticketId.slice(0, 8);
    const urgentPrefix = data.priority === 'URGENT' ? '🚨 ' : '';
    const subject = data.isNewTicket
      ? `${urgentPrefix}🎫 Nouveau ticket #${shortId} — ${data.organizationName} : ${data.subject}`
      : `${urgentPrefix}💬 Nouvelle réponse sur le ticket #${shortId} — ${data.organizationName}`;

    const body = `
      <h1>${data.isNewTicket ? '🎫 Nouveau ticket support' : '💬 Nouvelle réponse du créateur'}</h1>

      <ul>
        <li><strong>Sujet :</strong> ${this.escapeHtml(data.subject)}</li>
        <li><strong>Organisation :</strong> ${this.escapeHtml(data.organizationName)}</li>
        <li><strong>Auteur :</strong> ${this.escapeHtml(data.authorEmail)}</li>
        <li><strong>Priorité :</strong> ${this.escapeHtml(data.priority)}</li>
      </ul>

      <blockquote style="border-left: 4px solid #e5e7eb; margin: 20px 0; padding: 8px 16px; white-space: pre-wrap;">${this.escapeHtml(data.message)}</blockquote>

      ${ticketUrl ? `<p><a href="${ticketUrl}">Ouvrir le ticket</a></p>` : ''}
    `;

    await this.sendEmail(this.adminEmail, subject, body);
  }

  /**
   * Notify the creator when support replies to their ticket
   */
  async sendTicketReplyNotification(data: {
    to: string;
    ticketId: string;
    subject: string;
    message: string;
  }): Promise<void> {
    const supportUrl = this.buildFrontendUrl('/dashboard/support');
    const subject = `Réponse du support : ${data.subject}`;
    const body = `
      <h1>💬 Le support vous a répondu</h1>
      <p>Une réponse a été ajoutée à votre ticket « ${this.escapeHtml(data.subject)} » :</p>

      <blockquote style="border-left: 4px solid #e5e7eb; margin: 20px 0; padding: 8px 16px; white-space: pre-wrap;">${this.escapeHtml(data.message)}</blockquote>

      ${supportUrl ? `<p><a href="${supportUrl}">Voir le ticket</a></p>` : ''}
      <p>L'équipe Sublynk</p>
    `;

    await this.sendEmail(data.to, subject, body);
  }

  private buildFrontendUrl(path: string): string | null {
    const baseUrl =
      this.config.get<string>('FRONTEND_URL') ||
      this.config.get<string>('NEXT_PUBLIC_SITE_URL');
    if (!baseUrl) {
      return null;
    }
    return `${baseUrl.split(',')[0].trim().replace(/\/+$/, '')}${path}`;
  }

  /**
   * Send weekly recap of platform subscription activity to admin
   */
  async sendAdminWeeklyRecapEmail(data: {
    periodStart: Date;
    periodEnd: Date;
    newSubscribers: Array<{ organizationName: string; planName: string }>;
    paymentFailures: Array<{ organizationName: string; planName: string }>;
    cancellations: Array<{ organizationName: string; planName: string }>;
    suspensions: Array<{ organizationName: string; reason: string }>;
    activeSubscriptions: number;
  }): Promise<void> {
    if (!this.adminEmail) {
      this.logger.debug(
        'No ADMIN_NOTIFICATION_EMAIL configured, skipping weekly recap',
      );
      return;
    }

    const dateFormat = new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
    });
    const periodLabel = `${dateFormat.format(data.periodStart)} → ${dateFormat.format(data.periodEnd)}`;

    const listOrEmpty = (items: string[], emptyLabel: string): string =>
      items.length > 0
        ? `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`
        : `<p><em>${emptyLabel}</em></p>`;

    const subject = `📊 Récap hebdo Sublynk (${periodLabel}) — ${data.newSubscribers.length} nouveaux, ${data.cancellations.length} annulations`;

    const body = `
      <h1>📊 Récap hebdomadaire — ${periodLabel}</h1>

      <h2>✅ Actifs actuellement</h2>
      <p>${data.activeSubscriptions} abonnement(s) plateforme actif(s) ou en essai.</p>

      <h2>🎉 Nouveaux abonnés (${data.newSubscribers.length})</h2>
      ${listOrEmpty(
        data.newSubscribers.map(
          (item) =>
            `${this.escapeHtml(item.organizationName)} — ${this.escapeHtml(item.planName)}`,
        ),
        'Aucun nouvel abonné cette semaine.',
      )}

      <h2>⚠️ Échecs de paiement (${data.paymentFailures.length})</h2>
      ${listOrEmpty(
        data.paymentFailures.map(
          (item) =>
            `${this.escapeHtml(item.organizationName)} — ${this.escapeHtml(item.planName)}`,
        ),
        'Aucun échec de paiement cette semaine.',
      )}

      <h2>❌ Annulations (${data.cancellations.length})</h2>
      ${listOrEmpty(
        data.cancellations.map(
          (item) =>
            `${this.escapeHtml(item.organizationName)} — ${this.escapeHtml(item.planName)}`,
        ),
        'Aucune annulation cette semaine.',
      )}

      <h2>🚫 Suspensions (${data.suspensions.length})</h2>
      ${listOrEmpty(
        data.suspensions.map(
          (item) =>
            `${this.escapeHtml(item.organizationName)} — ${this.escapeHtml(item.reason)}`,
        ),
        'Aucune suspension cette semaine.',
      )}
    `;

    await this.sendEmail(this.adminEmail, subject, body);
    this.logger.log(
      `Admin weekly recap sent for period ${periodLabel}: ${data.newSubscribers.length} new, ${data.paymentFailures.length} failures, ${data.cancellations.length} cancellations`,
    );
  }

  private async sendEmail(
    to: string,
    subject: string,
    body: string,
  ): Promise<void> {
    // If Brevo is not configured, just log the email (without sensitive tokens)
    if (!this.brevoApi || !this.brevoEnabled) {
      this.logger.log(`[EMAIL - DEV MODE] To: ${to}, Subject: ${subject}`);
      // Redact sensitive tokens from body before logging to prevent token exposure
      const redactedBody = this.redactSensitiveUrls(body);
      this.logger.debug(`[EMAIL - DEV MODE] Body: ${redactedBody}`);
      return;
    }

    try {
      const htmlBody = this.wrapEmailTemplate(body, subject);

      const sendSmtpEmail = new Brevo.SendSmtpEmail();
      sendSmtpEmail.sender = {
        email: this.brevoFromEmail,
        name: this.brevoFromName,
      };
      sendSmtpEmail.to = [{ email: to }];
      sendSmtpEmail.subject = subject;
      sendSmtpEmail.htmlContent = htmlBody;
      sendSmtpEmail.textContent = this.htmlToText(body);

      await this.brevoApi.sendTransacEmail(sendSmtpEmail);
      this.logger.log(`Email sent successfully to ${to}`);
    } catch (error) {
      this.logger.error(
        `Failed to send email to ${to}: ${(error as Error).message}`,
      );
      // Don't throw - we don't want email failures to break the flow
    }
  }

  private wrapEmailTemplate(content: string, title: string): string {
    return `
<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
    h1 { color: #1a1a1a; font-size: 24px; margin-bottom: 20px; }
    p { margin: 10px 0; }
    a { color: #2563eb; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .footer { margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee; font-size: 12px; color: #666; }
  </style>
</head>
<body>
  ${content}
  <div class="footer">
    <p>Cet email a été envoyé automatiquement. Merci de ne pas y répondre.</p>
  </div>
</body>
</html>
    `.trim();
  }

  private htmlToText(html: string): string {
    return html
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => {
      const entities: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;',
      };
      return entities[character];
    });
  }

  private async sendTelegram(
    telegramUserId: string,
    message: string,
  ): Promise<void> {
    if (!this.telegramBotToken) {
      this.logger.warn(
        'Telegram bot token not configured, skipping notification',
      );
      return;
    }

    try {
      const url = `https://api.telegram.org/bot${this.telegramBotToken}/sendMessage`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: telegramUserId,
          text: message,
          parse_mode: 'HTML',
        }),
      });

      if (!response.ok) {
        const error = await response.text();
        this.logger.error(`Failed to send Telegram message: ${error}`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to send Telegram notification: ${(error as Error).message}`,
      );
    }
  }

  private async sendDiscord(
    discordUserId: string,
    message: string,
  ): Promise<void> {
    if (!this.discordBotToken) {
      this.logger.warn(
        'Discord bot token not configured, skipping notification',
      );
      return;
    }

    try {
      // First, create a DM channel with the user
      const createDmUrl = 'https://discord.com/api/v10/users/@me/channels';
      const dmResponse = await fetch(createDmUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${this.discordBotToken}`,
        },
        body: JSON.stringify({
          recipient_id: discordUserId,
        }),
      });

      if (!dmResponse.ok) {
        const error = await dmResponse.text();
        this.logger.error(`Failed to create Discord DM channel: ${error}`);
        return;
      }

      const dmChannel = (await dmResponse.json()) as { id: string };

      // Then send the message to the DM channel
      const sendMessageUrl = `https://discord.com/api/v10/channels/${dmChannel.id}/messages`;
      const messageResponse = await fetch(sendMessageUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${this.discordBotToken}`,
        },
        body: JSON.stringify({
          content: message,
        }),
      });

      if (!messageResponse.ok) {
        const error = await messageResponse.text();
        this.logger.error(`Failed to send Discord DM: ${error}`);
      } else {
        this.logger.log(`Discord DM sent to user ${discordUserId}`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to send Discord notification: ${(error as Error).message}`,
      );
    }
  }

  private getTemplate(
    type: NotificationType,
    data?: Record<string, unknown>,
  ): NotificationTemplate {
    const manageUrl =
      typeof data?.manageUrl === 'string' ? data.manageUrl : null;
    const templates: Record<NotificationType, NotificationTemplate> = {
      [NotificationType.PAYMENT_SUCCESS]: {
        subject: 'Paiement confirmé',
        emailBody: `
          <h1>Paiement confirmé</h1>
          <p>Votre paiement de ${data?.formattedAmount || ''} pour le plan "${data?.planName || ''}" a été traité avec succès.</p>
          <p>Merci pour votre confiance !</p>
          ${manageUrl ? `<p><a href="${manageUrl}">Gérer ou résilier mon abonnement</a></p>` : ''}
        `,
        telegramMessage: `✅ <b>Paiement confirmé</b>\n\nVotre paiement de ${data?.formattedAmount || ''} pour le plan "${data?.planName || ''}" a été traité avec succès.\n\nMerci pour votre confiance !${manageUrl ? `\n\n⚙️ <a href="${manageUrl}">Gérer ou résilier mon abonnement</a>` : ''}`,
        discordMessage: `✅ **Paiement confirmé**\n\nVotre paiement de ${data?.formattedAmount || ''} pour le plan "${data?.planName || ''}" a été traité avec succès.\n\nMerci pour votre confiance !${manageUrl ? `\n\nGérer ou résilier mon abonnement : ${manageUrl}` : ''}`,
      },

      [NotificationType.PAYMENT_FAILED]: {
        subject: 'Échec du paiement',
        emailBody: `
          <h1>Échec du paiement</h1>
          <p>Nous n'avons pas pu traiter votre paiement.</p>
          <p>Raison : ${data?.reason || 'Erreur inconnue'}</p>
          <p>Veuillez mettre à jour vos informations de paiement pour maintenir votre accès.</p>
          ${manageUrl ? `<p><a href="${manageUrl}">Mettre à jour ma carte ou résilier mon abonnement</a></p>` : ''}
        `,
        telegramMessage: `❌ <b>Échec du paiement</b>\n\nNous n'avons pas pu traiter votre paiement.\nRaison : ${data?.reason || 'Erreur inconnue'}\n\nVeuillez mettre à jour vos informations de paiement.${manageUrl ? `\n\n💳 <a href="${manageUrl}">Mettre à jour ma carte ou résilier</a>` : ''}`,
        discordMessage: `❌ **Échec du paiement**\n\nNous n'avons pas pu traiter votre paiement.\nRaison : ${data?.reason || 'Erreur inconnue'}\n\nVeuillez mettre à jour vos informations de paiement.${manageUrl ? `\n\nMettre à jour ma carte ou résilier : ${manageUrl}` : ''}`,
      },

      [NotificationType.SUBSCRIPTION_RENEWED]: {
        subject: 'Abonnement renouvelé',
        emailBody: `
          <h1>Abonnement renouvelé</h1>
          <p>Votre abonnement "${data?.planName || ''}" a été renouvelé avec succès.</p>
          <p>Prochaine facturation : ${data?.nextBillingDate || ''}</p>
        `,
        telegramMessage: `🔄 <b>Abonnement renouvelé</b>\n\nVotre abonnement "${data?.planName || ''}" a été renouvelé avec succès.\n\nProchaine facturation : ${data?.nextBillingDate || ''}`,
        discordMessage: `🔄 **Abonnement renouvelé**\n\nVotre abonnement "${data?.planName || ''}" a été renouvelé avec succès.\n\nProchaine facturation : ${data?.nextBillingDate || ''}`,
      },

      [NotificationType.SUBSCRIPTION_CANCELED]: {
        subject: 'Abonnement annulé',
        emailBody: `
          <h1>Abonnement annulé</h1>
          <p>Votre abonnement "${data?.planName || ''}" a été annulé.</p>
          <p>Vous conservez votre accès jusqu'à la fin de la période payée.</p>
        `,
        telegramMessage: `⚠️ <b>Abonnement annulé</b>\n\nVotre abonnement "${data?.planName || ''}" a été annulé.\n\nVous conservez votre accès jusqu'à la fin de la période payée.`,
        discordMessage: `⚠️ **Abonnement annulé**\n\nVotre abonnement "${data?.planName || ''}" a été annulé.\n\nVous conservez votre accès jusqu'à la fin de la période payée.`,
      },

      [NotificationType.REFUND_PROCESSED]: {
        subject: 'Remboursement effectué',
        emailBody: `
          <h1>Remboursement effectué</h1>
          <p>Votre remboursement a été traité avec succès.</p>
          <p>Le montant sera crédité sur votre compte dans les 5 à 10 jours ouvrés.</p>
        `,
        telegramMessage: `💸 <b>Remboursement effectué</b>\n\nVotre remboursement a été traité avec succès.\n\nLe montant sera crédité sur votre compte dans les 5 à 10 jours ouvrés.`,
        discordMessage: `💸 **Remboursement effectué**\n\nVotre remboursement a été traité avec succès.\n\nLe montant sera crédité sur votre compte dans les 5 à 10 jours ouvrés.`,
      },

      [NotificationType.CHANNEL_ACCESS_GRANTED]: {
        subject: 'Accès accordé',
        emailBody: `
          <h1>Accès accordé</h1>
          <p>Votre accès au channel "${data?.channelTitle || ''}" a été activé.</p>
          ${data?.inviteLink ? `<p><a href="${data.inviteLink}">Cliquez ici pour rejoindre</a></p>` : ''}
        `,
        telegramMessage: `🎉 <b>Accès accordé</b>\n\nVotre accès au channel "${data?.channelTitle || ''}" a été activé.${data?.inviteLink ? `\n\n👉 <a href="${data.inviteLink}">Rejoindre le channel</a>` : ''}`,
        discordMessage: `🎉 **Accès accordé**\n\nVotre accès au serveur "${data?.channelTitle || ''}" a été activé.\n\nVotre rôle a été attribué automatiquement.`,
      },

      [NotificationType.CHANNEL_ACCESS_REVOKED]: {
        subject: 'Accès révoqué',
        emailBody: `
          <h1>Accès révoqué</h1>
          <p>Votre accès au channel "${data?.channelTitle || ''}" a été révoqué.</p>
          <p>Raison : ${data?.reason || 'Non spécifiée'}</p>
        `,
        telegramMessage: `🚫 <b>Accès révoqué</b>\n\nVotre accès au channel "${data?.channelTitle || ''}" a été révoqué.\n\nRaison : ${data?.reason || 'Non spécifiée'}`,
        discordMessage: `🚫 **Accès révoqué**\n\nVotre accès au serveur "${data?.channelTitle || ''}" a été révoqué.\n\nRaison : ${data?.reason || 'Non spécifiée'}`,
      },

      [NotificationType.INVITE_LINK_SENT]: {
        subject: "Lien d'invitation",
        emailBody: `
          <h1>Votre lien d'invitation</h1>
          <p>Voici votre lien pour rejoindre le channel "${data?.channelTitle || ''}":</p>
          <p><a href="${data?.inviteLink || '#'}">${data?.inviteLink || ''}</a></p>
          <p><em>Ce lien est personnel et à usage unique.</em></p>
        `,
        telegramMessage: `📨 <b>Lien d'invitation</b>\n\nVoici votre lien pour rejoindre le channel "${data?.channelTitle || ''}":\n\n👉 <a href="${data?.inviteLink || '#'}">Rejoindre maintenant</a>\n\n<i>Ce lien est personnel et à usage unique.</i>`,
        discordMessage: `📨 **Lien d'invitation**\n\nVoici votre lien pour rejoindre le channel "${data?.channelTitle || ''}":\n\n👉 ${data?.inviteLink || ''}\n\n*Ce lien est personnel et à usage unique.*`,
      },

      [NotificationType.SUBSCRIPTION_EXPIRING]: {
        subject: 'Votre abonnement expire bientôt',
        emailBody: `
          <h1>Abonnement bientôt expiré</h1>
          <p>Votre abonnement expire dans quelques jours.</p>
          <p>Renouvelez-le maintenant pour continuer à profiter de votre accès.</p>
        `,
        telegramMessage: `⏰ <b>Abonnement bientôt expiré</b>\n\nVotre abonnement expire dans quelques jours.\n\nRenouvelez-le maintenant pour continuer à profiter de votre accès.`,
        discordMessage: `⏰ **Abonnement bientôt expiré**\n\nVotre abonnement expire dans quelques jours.\n\nRenouvelez-le maintenant pour continuer à profiter de votre accès.`,
      },

      [NotificationType.PAYMENT_REMINDER]: {
        subject: 'Rappel de paiement',
        emailBody: `
          <h1>Rappel de paiement</h1>
          <p>Nous n'avons pas pu traiter votre paiement.</p>
          <p>Veuillez mettre à jour vos informations de paiement pour éviter toute interruption de service.</p>
        `,
        telegramMessage: `💳 <b>Rappel de paiement</b>\n\nNous n'avons pas pu traiter votre paiement.\n\nVeuillez mettre à jour vos informations de paiement.`,
        discordMessage: `💳 **Rappel de paiement**\n\nNous n'avons pas pu traiter votre paiement.\n\nVeuillez mettre à jour vos informations de paiement.`,
      },
    };

    return templates[type];
  }

  private formatAmount(amountCents: number, currency: string): string {
    return new Intl.NumberFormat('fr-FR', {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).format(amountCents / 100);
  }

  /**
   * Redact sensitive tokens from URLs in email body before logging.
   * This prevents tokens from being exposed in logs.
   */
  private redactSensitiveUrls(body: string): string {
    // Redact token query parameters in URLs
    // Matches: ?token=xxx or &token=xxx
    return body
      .replace(/([?&]token=)[A-Za-z0-9_-]+/gi, '$1[REDACTED]')
      .replace(/(\/abonnement\/)[A-Za-z0-9_.-]+/g, '$1[REDACTED]');
  }

  /**
   * Send VIP monthly report email with performance metrics
   */
  async sendVipReportEmail(data: {
    to: string;
    organizationName: string;
    channelsCount: number;
    customersCount: number;
    salesGenerated: number;
    offersCreated: number;
  }): Promise<void> {
    const formattedSales = new Intl.NumberFormat('fr-FR', {
      style: 'currency',
      currency: 'EUR',
    }).format(data.salesGenerated / 100);

    const subject = `📊 Votre rapport mensuel - ${data.organizationName}`;
    const body = `
      <h1>📊 Votre activité ce mois</h1>
      <p>Bonjour,</p>
      <p>Voici un résumé de votre activité sur <strong>Sublynk</strong> :</p>

      <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
        <table style="width: 100%; border-collapse: collapse;">
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #e5e7eb;">
              <strong>📦 Offres créées</strong>
            </td>
            <td style="padding: 10px; text-align: right; border-bottom: 1px solid #e5e7eb;">
              <strong>${data.offersCreated}</strong>
            </td>
          </tr>
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #e5e7eb;">
              <strong>📺 Canaux configurés</strong>
            </td>
            <td style="padding: 10px; text-align: right; border-bottom: 1px solid #e5e7eb;">
              <strong>${data.channelsCount}</strong>
            </td>
          </tr>
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #e5e7eb;">
              <strong>👥 Clients</strong>
            </td>
            <td style="padding: 10px; text-align: right; border-bottom: 1px solid #e5e7eb;">
              <strong>${data.customersCount}</strong>
            </td>
          </tr>
          <tr>
            <td style="padding: 10px;">
              <strong>💰 Ventes générées</strong>
            </td>
            <td style="padding: 10px; text-align: right;">
              <strong style="color: #059669;">${formattedSales}</strong>
            </td>
          </tr>
        </table>
      </div>

      <p>Continuez comme ça ! 🎉</p>
      <p>L'équipe Sublynk</p>
    `;

    await this.sendEmail(data.to, subject, body);
    this.logger.log(`VIP report email sent to ${data.to}`);
  }

  /**
   * Send loyalty reward notification email to ambassadors
   */
  async sendLoyaltyRewardEmail(data: {
    to: string;
    organizationName: string;
    tier: string;
  }): Promise<void> {
    const tierEmoji =
      data.tier === 'GOLD'
        ? '🥇'
        : data.tier === 'SILVER'
          ? '🥈'
          : data.tier === 'BRONZE'
            ? '🥉'
            : '⭐';

    const subject = `🎁 Récompense fidélité - 1 mois offert !`;
    const body = `
      <h1>🎁 Merci pour votre fidélité !</h1>
      <p>Bonjour,</p>
      <p>En tant qu'ambassadeur <strong>${tierEmoji} ${data.tier}</strong> de <strong>${data.organizationName}</strong>, nous tenons à vous remercier pour votre fidélité.</p>

      <div style="background-color: #d1fae5; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: center;">
        <p style="font-size: 24px; margin: 0;">🎉</p>
        <p style="font-size: 18px; font-weight: bold; margin: 10px 0;">
          Vous avez reçu <span style="color: #059669;">1 mois gratuit</span> !
        </p>
        <p style="margin: 0; color: #065f46;">
          Votre abonnement a été prolongé automatiquement.
        </p>
      </div>

      <p>Continuez à développer votre communauté avec Sublynk !</p>
      <p>L'équipe Sublynk</p>
    `;

    await this.sendEmail(data.to, subject, body);
    this.logger.log(`Loyalty reward email sent to ${data.to}`);
  }

  /**
   * Send payment warning email to organization (J+5 before suspension)
   */
  async sendPlatformPaymentWarningEmail(data: {
    to: string;
    organizationName: string;
    daysRemaining: number;
    billingPortalUrl?: string;
  }): Promise<void> {
    const subject = `⚠️ Action requise : Paiement en attente pour ${data.organizationName}`;
    const billingLink = data.billingPortalUrl
      ? `<p><a href="${data.billingPortalUrl}" style="background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">Mettre à jour mes informations de paiement</a></p>`
      : '';

    const body = `
      <h1>⚠️ Votre abonnement Sublynk est en attente de paiement</h1>
      <p>Bonjour,</p>
      <p>Nous n'avons pas pu traiter le paiement pour votre compte <strong>${data.organizationName}</strong>.</p>

      <p style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; margin: 20px 0;">
        <strong>⏰ Il vous reste ${data.daysRemaining} jour${data.daysRemaining > 1 ? 's' : ''}</strong> pour régulariser votre situation avant la suspension de votre compte.
      </p>

      <h2>Que se passe-t-il si je ne régularise pas ?</h2>
      <ul>
        <li>❌ Votre compte sera suspendu</li>
        <li>❌ Vos abonnés perdront l'accès à vos channels</li>
        <li>❌ Vous ne pourrez plus recevoir de paiements</li>
      </ul>

      ${billingLink}

      <p>Si vous rencontrez des difficultés, n'hésitez pas à nous contacter.</p>
      <p>L'équipe Sublynk</p>
    `;

    await this.sendEmail(data.to, subject, body);
    this.logger.log(
      `Platform payment warning email sent to ${data.to} for ${data.organizationName}`,
    );
  }

  /**
   * Send suspension notification email to organization
   */
  async sendPlatformSuspensionEmail(data: {
    to: string;
    organizationName: string;
    reason: string;
    supportEmail?: string;
  }): Promise<void> {
    const subject = `🚫 Compte suspendu : ${data.organizationName}`;
    const supportContact = data.supportEmail
      ? `<p>Pour toute question, contactez-nous à <a href="mailto:${data.supportEmail}">${data.supportEmail}</a></p>`
      : '';

    const body = `
      <h1>🚫 Votre compte Sublynk a été suspendu</h1>
      <p>Bonjour,</p>
      <p>Nous avons dû suspendre votre compte <strong>${data.organizationName}</strong>.</p>

      <p style="background-color: #fee2e2; border-left: 4px solid #ef4444; padding: 16px; margin: 20px 0;">
        <strong>Raison :</strong> ${data.reason}
      </p>

      <h2>Conséquences de la suspension</h2>
      <ul>
        <li>❌ Tous les accès de vos abonnés ont été révoqués</li>
        <li>❌ Vous ne pouvez plus recevoir de nouveaux paiements</li>
        <li>❌ Votre page de vente est désactivée</li>
      </ul>

      <h2>Comment réactiver mon compte ?</h2>
      <p>Pour réactiver votre compte, vous devez :</p>
      <ol>
        <li>Régulariser votre situation de paiement</li>
        <li>Contacter notre équipe support</li>
      </ol>

      ${supportContact}

      <p>Nous restons à votre disposition.</p>
      <p>L'équipe Sublynk</p>
    `;

    await this.sendEmail(data.to, subject, body);
    this.logger.log(
      `Platform suspension email sent to ${data.to} for ${data.organizationName}`,
    );
  }
}
