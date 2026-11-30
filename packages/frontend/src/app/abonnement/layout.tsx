import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Gérer mon abonnement",
  robots: { index: false, follow: false },
};

export default function SubscriberPortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
