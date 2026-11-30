"use client";

import { subscriberPortalApi } from "@/lib/api/subscriber-portal";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

interface SubscriberPortalPageProps {
  params: Promise<{ token: string }>;
}

/**
 * Target of the "Gérer ou résilier mon abonnement" link sent to buyers:
 * opens the Stripe customer portal of their subscription.
 */
export default function SubscriberPortalPage({
  params,
}: SubscriberPortalPageProps) {
  const t = useTranslations("subscriberPortalPage");
  const [error, setError] = useState<"invalid" | "unavailable" | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function openPortal() {
      try {
        const { token } = await params;
        const { url } = await subscriberPortalApi.openSession(token);
        if (!cancelled) {
          window.location.replace(url);
        }
      } catch (err) {
        const status = (err as { response?: { status?: number } }).response
          ?.status;
        if (!cancelled) {
          setError(status === 404 ? "invalid" : "unavailable");
        }
      }
    }

    openPortal();

    return () => {
      cancelled = true;
    };
  }, [params]);

  if (!error) {
    return (
      <div className="min-h-screen bg-surface flex items-center justify-center px-4">
        <div className="text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-purple-600 border-t-transparent mx-auto" />
          <p className="mt-3 text-sm text-text-secondary">{t("loading")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-surface flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl border border-border-custom bg-white p-8 shadow-sm text-center">
        <h1 className="text-xl font-semibold text-text-primary">
          {t(`${error}.title`)}
        </h1>
        <p className="mt-2 text-text-secondary">{t(`${error}.message`)}</p>
        {error === "invalid" && (
          <p className="mt-4 text-sm text-text-secondary">{t("invalid.help")}</p>
        )}
      </div>
    </div>
  );
}
