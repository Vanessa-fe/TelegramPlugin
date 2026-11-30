import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/dashboard/',
          '/admin/',
          '/checkout/',
          '/abonnement/',
          '/en/dashboard/',
          '/en/admin/',
          '/en/checkout/',
          '/en/abonnement/',
        ],
      },
    ],
    sitemap: 'https://sublynk.fr/sitemap.xml',
  };
}
