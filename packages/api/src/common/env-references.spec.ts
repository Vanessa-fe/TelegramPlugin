import {
  dropUnresolvedEnvReferences,
  isUnresolvedEnvReference,
} from './env-references';

describe('isUnresolvedEnvReference', () => {
  it.each([
    '{{environment.BREVO_FROM_NAME}}',
    '{{ project.DATABASE_URL }}',
    '{{team.API_KEY}}',
    '{{server.HOST}}',
    'postgres://{{environment.DB_USER}}@db:5432/app',
  ])('flags %s', (value) => {
    expect(isUnresolvedEnvReference(value)).toBe(true);
  });

  it.each([
    undefined,
    '',
    'Sublynk',
    'contact@sublynk.fr',
    '{{name}}',
    '{{other.NAME}}',
    'Bonjour {{ prénom }}',
  ])('keeps %s', (value) => {
    expect(isUnresolvedEnvReference(value)).toBe(false);
  });
});

describe('dropUnresolvedEnvReferences', () => {
  it('removes only the unresolved variables and returns their names', () => {
    const env: NodeJS.ProcessEnv = {
      BREVO_FROM_NAME: '{{environment.BREVO_FROM_NAME}}',
      BREVO_FROM_EMAIL: 'contact@sublynk.fr',
      ADMIN_NOTIFICATION_EMAIL: '{{ project.ADMIN_EMAIL }}',
    };

    expect(dropUnresolvedEnvReferences(env)).toEqual([
      'ADMIN_NOTIFICATION_EMAIL',
      'BREVO_FROM_NAME',
    ]);
    expect(env).toEqual({ BREVO_FROM_EMAIL: 'contact@sublynk.fr' });
  });

  it('returns an empty list when every reference was filled', () => {
    const env: NodeJS.ProcessEnv = { BREVO_FROM_NAME: 'Sublynk' };

    expect(dropUnresolvedEnvReferences(env)).toEqual([]);
    expect(env).toEqual({ BREVO_FROM_NAME: 'Sublynk' });
  });
});
