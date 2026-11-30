import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { assertTelegramBotSecret, ZodValidationPipe } from '../../common';
import { Public } from '../auth/decorators/public.decorator';
import { SubscriberPortalService } from './subscriber-portal.service';

const telegramSubscriptionsSchema = z.object({
  telegramUserId: z
    .union([z.string(), z.number()])
    .transform((value) => String(value).trim())
    .refine((value) => /^\d+$/.test(value), {
      message: 'telegramUserId invalide',
    }),
});

type TelegramSubscriptionsDto = z.infer<typeof telegramSubscriptionsSchema>;

/** Buyer self-service: "Gérer ou résilier mon abonnement". */
@Controller('subscriber-portal')
export class SubscriberPortalController {
  constructor(
    private readonly subscriberPortalService: SubscriberPortalService,
    private readonly config: ConfigService,
  ) {}

  /** Called by the /abonnement page: returns a fresh Stripe portal URL. */
  @Get('session/:token')
  @Public()
  openSession(@Param('token') token: string) {
    return this.subscriberPortalService.openPortalSession(token);
  }

  /** Called by the Telegram bot /abonnement command (shared secret). */
  @Post('telegram')
  @Public()
  async listForTelegram(
    @Headers('x-telegram-stars-secret') secret: string | undefined,
    @Body(new ZodValidationPipe(telegramSubscriptionsSchema))
    body: TelegramSubscriptionsDto,
  ) {
    assertTelegramBotSecret(this.config, secret);

    const subscriptions =
      await this.subscriberPortalService.listForTelegramUser(
        body.telegramUserId,
      );
    return { subscriptions };
  }
}
