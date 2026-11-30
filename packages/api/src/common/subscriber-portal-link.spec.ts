import type { ConfigService } from '@nestjs/config';
import {
  buildSubscriberPortalUrl,
  isStripeManagedSubscription,
  signSubscriberPortalToken,
  verifySubscriberPortalToken,
} from './subscriber-portal-link';

const SUBSCRIPTION_ID = '0b6f3a2e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';
const SECRET = 'test-secret';

function configWith(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe('subscriber portal link', () => {
  it('verifies a token it signed', () => {
    const token = signSubscriberPortalToken(SUBSCRIPTION_ID, SECRET);
    expect(verifySubscriberPortalToken(token, SECRET)).toBe(SUBSCRIPTION_ID);
  });

  it('rejects a token signed with another secret', () => {
    const token = signSubscriberPortalToken(SUBSCRIPTION_ID, 'other-secret');
    expect(verifySubscriberPortalToken(token, SECRET)).toBeNull();
  });

  it('rejects a token pointing to another subscription', () => {
    const [, signature] = signSubscriberPortalToken(
      SUBSCRIPTION_ID,
      SECRET,
    ).split('.');
    const forged = `1b6f3a2e-1c4d-4e5f-8a9b-0c1d2e3f4a5b.${signature}`;
    expect(verifySubscriberPortalToken(forged, SECRET)).toBeNull();
  });

  it.each([
    '',
    'abc',
    `${SUBSCRIPTION_ID}.`,
    `${SUBSCRIPTION_ID}.a.b`,
    'not-a-uuid.sig',
  ])('rejects the malformed token %p', (token) => {
    expect(verifySubscriberPortalToken(token, SECRET)).toBeNull();
  });

  it('only treats recurring Stripe subscriptions as manageable', () => {
    expect(isStripeManagedSubscription({ externalId: 'sub_1' }, 'acct_1')).toBe(
      true,
    );
    expect(isStripeManagedSubscription({ externalId: 'sub_1' }, null)).toBe(
      false,
    );
    expect(isStripeManagedSubscription({ externalId: null }, 'acct_1')).toBe(
      false,
    );
    expect(
      isStripeManagedSubscription({ externalId: 'stars_1' }, 'acct_1'),
    ).toBe(false);
  });

  it('builds the link on the first frontend origin', () => {
    const url = buildSubscriberPortalUrl(
      configWith({
        JWT_ACCESS_SECRET: SECRET,
        FRONTEND_URL: 'https://sublynk.test/, https://www.sublynk.test',
      }),
      SUBSCRIPTION_ID,
    );
    expect(url).toBe(
      `https://sublynk.test/abonnement/${signSubscriberPortalToken(SUBSCRIPTION_ID, SECRET)}`,
    );
  });

  it('builds no link without a frontend URL or secret', () => {
    expect(
      buildSubscriberPortalUrl(
        configWith({ JWT_ACCESS_SECRET: SECRET }),
        SUBSCRIPTION_ID,
      ),
    ).toBeNull();
    expect(
      buildSubscriberPortalUrl(
        configWith({ FRONTEND_URL: 'https://sublynk.test' }),
        SUBSCRIPTION_ID,
      ),
    ).toBeNull();
  });
});
