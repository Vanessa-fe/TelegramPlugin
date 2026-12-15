import path from "node:path";
import { fileURLToPath } from "node:url";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const monorepoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Anciennes adresses (avant : public/_redirects de Netlify) renvoyées vers le domaine principal
const LEGACY_HOSTS = ["www.sublynk.fr", "sublynk.eu", "www.sublynk.eu"];

const nextConfig = {
  // Serveur Node autonome pour l'image Docker (voir packages/frontend/Dockerfile).
  // Dans un monorepo, Next doit tracer les dépendances depuis la racine du repo.
  output: "standalone",
  outputFileTracingRoot: monorepoRoot,
  // PostHog appelle des adresses qui finissent par « / » : sans ça, Next les redirigerait
  skipTrailingSlashRedirect: true,
  async redirects() {
    return LEGACY_HOSTS.map((host) => ({
      source: "/:path*",
      has: [{ type: "host", value: host }],
      destination: "https://sublynk.fr/:path*",
      permanent: true,
    }));
  },
  async rewrites() {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
    return [
      // Relais PostHog (région UE) depuis le domaine du site (avant : netlify.toml)
      { source: "/slk-r/static/:path*", destination: "https://eu-assets.i.posthog.com/static/:path*" },
      { source: "/slk-r/array/:path*", destination: "https://eu-assets.i.posthog.com/array/:path*" },
      { source: "/slk-r/:path*", destination: "https://eu.i.posthog.com/:path*" },
      {
        source: '/api/:path*',
        destination: `${apiUrl}/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/favicon-16x16.png',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/favicon-32x32.png',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/apple-touch-icon.png',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/android-chrome-192x192.png',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/android-chrome-512x512.png',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/site.webmanifest',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/og-image.png',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/logo_160.svg',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/maintenance.html',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
          },
        ],
      },
      {
        source: '/fonts/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
      {
        source: '/_next/static/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
