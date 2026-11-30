"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import {
  Users,
  RefreshCw,
  Building2,
  Mail,
  MessageCircle,
  UserCheck,
  CreditCard,
  CheckCircle,
  XCircle,
  Clock,
  MoreHorizontal,
  ExternalLink,
  Ban,
  PlayCircle,
  AlertTriangle,
  Activity,
  Eye,
  EyeOff,
  Coins,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SuspendOrganizationDialog } from "@/components/admin/suspend-organization-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import apiClient from "@/lib/api-client";
import { organizationsApi } from "@/lib/api/organizations";

type HealthScoreLevel = "green" | "orange" | "red";
type SellingBlocker =
  | "PLATFORM_PLAN"
  | "STRIPE_NOT_CONNECTED"
  | "STRIPE_INCOMPLETE";
type CreatorFilter = "all" | "active" | "inactive" | "suspended" | "at_risk";

interface HealthScore {
  level: HealthScoreLevel;
  score: number;
  factors: {
    loginRecency: HealthScoreLevel;
    activityLevel: HealthScoreLevel;
    paymentStatus: HealthScoreLevel;
    revenueHealth: HealthScoreLevel;
  };
  lastLoginAt: string | null;
  daysSinceLogin: number | null;
  recentSalesCount: number;
  recentRevenueChange: number | null;
}

interface Creator {
  id: string;
  name: string;
  slug: string;
  billingEmail: string;
  saasActive: boolean;
  suspendedAt: string | null;
  createdAt: string;
  ownerEmail: string | null;
  channelsCount: number;
  customersCount: number;
  prospectsCount: number;
  checkoutsStartedCount: number;
  payingCustomersCount: number;
  activeSubscriptionsCount: number;
  salesCount: number;
  platformPlan: string | null;
  platformStatus: string | null;
  sellingBlockers: SellingBlocker[];
  paymentRisk: {
    isAtRisk: boolean;
    daysOverdue: number | null;
    failedAttempts: number;
    daysUntilBlock: number | null;
  } | null;
  healthScore: HealthScore;
}

interface CommissionSummary {
  totals: { currency: string; netCommissionCents: number }[];
  byOrganization: {
    organizationId: string | null;
    netCommissionCents: number;
  }[];
}

const blockerLabels: Record<SellingBlocker, string> = {
  PLATFORM_PLAN: "Pas d'abonnement Sublynk actif",
  STRIPE_NOT_CONNECTED: "Stripe non connecté",
  STRIPE_INCOMPLETE: "Stripe à finaliser",
};

const filterHelp: Record<CreatorFilter, string | null> = {
  all: null,
  active:
    "Abonnement Sublynk actif et compte Stripe qui accepte les paiements : leurs acheteurs peuvent payer.",
  inactive:
    "Il leur manque un abonnement Sublynk actif ou un compte Stripe prêt : leurs acheteurs ne peuvent pas payer. La raison est indiquée sous le plan.",
  at_risk:
    "Créateurs prêts à vendre dont le score santé est orange ou rouge : pas de connexion depuis plus de 14 jours, aucune vente sur 30 jours, ventes en baisse ou abonnement Sublynk impayé. La raison est indiquée sous le score.",
  suspended: "Comptes suspendus manuellement depuis le menu Actions.",
};

/** Same thresholds as the health score: orange after 14 days, red after 30 */
const loginRecencyText: Record<HealthScoreLevel, string> = {
  green: "text-gray-500",
  orange: "text-orange-600",
  red: "text-red-600",
};

function formatDaysAgo(days: number | null): string {
  if (days === null) return "";
  if (days <= 0) return "aujourd'hui";
  if (days === 1) return "hier";
  return `il y a ${days} j`;
}

/** Plain-language reasons behind an orange or red health score */
function healthReasons(health: HealthScore): string[] {
  const { factors, daysSinceLogin, recentRevenueChange } = health;
  const reasons: string[] = [];

  if (factors.loginRecency !== "green") {
    reasons.push(
      daysSinceLogin === null
        ? "Jamais connecté"
        : `Pas connecté depuis ${daysSinceLogin} j`,
    );
  }
  if (factors.activityLevel === "red") {
    reasons.push("Aucune vente ni abonné actif");
  } else if (factors.activityLevel === "orange") {
    reasons.push("Aucune vente sur 30 j");
  }
  if (factors.paymentStatus === "red") {
    reasons.push("Abonnement Sublynk impayé ou compte suspendu");
  } else if (factors.paymentStatus === "orange") {
    reasons.push("Ne peut pas vendre");
  }
  // Without a previous period, a weak trend is the "no sale" reason above
  if (factors.revenueHealth !== "green" && recentRevenueChange !== null) {
    reasons.push(`Ventes en baisse de ${Math.abs(recentRevenueChange)} %`);
  }
  return reasons;
}

const isAtRisk = (creator: Creator) =>
  !creator.suspendedAt &&
  creator.saasActive &&
  (creator.healthScore.level === "red" ||
    creator.healthScore.level === "orange");

const statusConfig: Record<
  string,
  { className: string; label: string; icon: typeof CheckCircle }
> = {
  ACTIVE: {
    className: "bg-green-100 text-green-700",
    label: "Actif",
    icon: CheckCircle,
  },
  TRIALING: {
    className: "bg-purple-100 text-purple-700",
    label: "Essai",
    icon: Clock,
  },
  PAST_DUE: {
    className: "bg-red-100 text-red-700",
    label: "Impayé",
    icon: XCircle,
  },
  CANCELED: {
    className: "bg-gray-100 text-gray-500",
    label: "Annulé",
    icon: XCircle,
  },
};

export default function CreatorsPage() {
  const t = useTranslations("admin");
  const locale = useLocale();
  const [creators, setCreators] = useState<Creator[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [filter, setFilter] = useState<CreatorFilter>("all");
  // Net commission of the last 30 days by organization id; null if unknown
  const [commissionByCreator, setCommissionByCreator] = useState<Map<
    string,
    number
  > | null>(null);
  const [totalCommission, setTotalCommission] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [creatorToSuspend, setCreatorToSuspend] = useState<Creator | null>(
    null,
  );
  const [hideSuspended, setHideSuspended] = useState(true);

  const handleSuspend = (creator: Creator) => {
    setCreatorToSuspend(creator);
  };

  const confirmSuspend = async (reason?: string) => {
    if (!creatorToSuspend) return;

    setActionLoading(creatorToSuspend.id);
    try {
      await organizationsApi.suspend(creatorToSuspend.id, reason);
      await loadCreators();
      setCreatorToSuspend(null);
    } catch {
      alert("Erreur lors de la suspension");
    } finally {
      setActionLoading(null);
    }
  };

  const handleUnsuspend = async (creator: Creator) => {
    if (!confirm(`Réactiver "${creator.name}" ?`)) return;

    setActionLoading(creator.id);
    try {
      await organizationsApi.unsuspend(creator.id);
      await loadCreators();
    } catch {
      alert("Erreur lors de la réactivation");
    } finally {
      setActionLoading(null);
    }
  };

  async function loadCreators() {
    setIsLoading(true);
    const [creatorsResult, commissionsResult] = await Promise.allSettled([
      apiClient.get<Creator[]>("/admin/dashboard/creators"),
      apiClient.get<CommissionSummary>("/admin/dashboard/commissions?days=30"),
    ]);

    setCreators(
      creatorsResult.status === "fulfilled" ? creatorsResult.value.data : [],
    );
    if (commissionsResult.status === "fulfilled") {
      const byCreator = new Map<string, number>();
      for (const item of commissionsResult.value.data.byOrganization) {
        if (!item.organizationId) continue;
        byCreator.set(
          item.organizationId,
          (byCreator.get(item.organizationId) ?? 0) + item.netCommissionCents,
        );
      }
      setCommissionByCreator(byCreator);
      setTotalCommission(
        commissionsResult.value.data.totals.reduce(
          (sum, total) => sum + total.netCommissionCents,
          0,
        ),
      );
    } else {
      setCommissionByCreator(null);
      setTotalCommission(null);
    }
    setIsLoading(false);
  }

  useEffect(() => {
    // The dashboard links here with ?filter=at-risk
    if (new URLSearchParams(window.location.search).get("filter") === "at-risk") {
      setFilter("at_risk");
    }
    loadCreators();
  }, []);

  const filteredCreators = creators.filter((creator) => {
    if (filter === "active") return creator.saasActive && !creator.suspendedAt;
    if (filter === "inactive")
      return !creator.saasActive && !creator.suspendedAt;
    if (filter === "suspended") return !!creator.suspendedAt;
    if (filter === "at_risk") return isAtRisk(creator);
    return !hideSuspended || !creator.suspendedAt;
  });

  const suspendedCount = creators.filter(
    (creator) => creator.suspendedAt,
  ).length;
  const readyCount = creators.filter(
    (creator) => creator.saasActive && !creator.suspendedAt,
  ).length;
  const notReadyCount = creators.filter(
    (creator) => !creator.saasActive && !creator.suspendedAt,
  ).length;
  const atRiskCount = creators.filter(isAtRisk).length;

  const formatCents = (cents: number) =>
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "EUR",
    }).format(cents / 100);
  const visibleAllCount = hideSuspended
    ? creators.length - suspendedCount
    : creators.length;

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString(locale, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  };

  if (isLoading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-purple-600 border-t-transparent" />
          <p className="mt-3 text-sm text-gray-500">Chargement...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold lg:text-3xl">
            {t("nav.creators")}
          </h1>
          <p className="mt-1 text-gray-500">
            Vue d&apos;ensemble des créateurs et de leur activité
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => loadCreators()}
          className="gap-2"
        >
          <RefreshCw className="h-4 w-4" />
          Actualiser
        </Button>
      </div>

      {/* Stats summary */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border bg-white p-4">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-purple-100 p-2">
              <Users className="h-5 w-5 text-purple-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{creators.length}</p>
              <p className="text-sm text-gray-500">
                Total créateurs
                {suspendedCount > 0 && ` (dont ${suspendedCount} suspendus)`}
              </p>
            </div>
          </div>
        </div>
        <div className="rounded-lg border bg-white p-4">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-green-100 p-2">
              <CheckCircle className="h-5 w-5 text-green-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{readyCount}</p>
              <p className="text-sm text-gray-500">Prêts à vendre</p>
            </div>
          </div>
        </div>
        <div className="rounded-lg border bg-white p-4">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-gray-100 p-2">
              <XCircle className="h-5 w-5 text-gray-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{notReadyCount}</p>
              <p className="text-sm text-gray-500">Pas prêts à vendre</p>
            </div>
          </div>
        </div>
        <div className="rounded-lg border border-purple-200 bg-purple-50 p-4">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-purple-100 p-2">
              <Coins className="h-5 w-5 text-purple-600" />
            </div>
            <div>
              <p className="text-2xl font-bold text-purple-900">
                {totalCommission === null ? "—" : formatCents(totalCommission)}
              </p>
              <p className="text-sm text-purple-700">Ma commission (30 j)</p>
            </div>
          </div>
        </div>
      </div>

      {/* Filter tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {(["all", "active", "inactive", "at_risk", "suspended"] as const).map(
            (f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  filter === f
                    ? f === "suspended"
                      ? "bg-red-100 text-red-700"
                      : f === "at_risk"
                        ? "bg-orange-100 text-orange-700"
                        : "bg-purple-100 text-purple-700"
                    : "text-gray-600 hover:bg-gray-100"
                }`}
              >
                {f === "all" && `Tous (${visibleAllCount})`}
                {f === "active" && `Prêts à vendre (${readyCount})`}
                {f === "inactive" && `Pas prêts à vendre (${notReadyCount})`}
                {f === "at_risk" && `⚠️ À risque (${atRiskCount})`}
                {f === "suspended" && `Suspendus (${suspendedCount})`}
              </button>
            ),
          )}
        </div>

        {filter === "all" && suspendedCount > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => setHideSuspended((hidden) => !hidden)}
          >
            {hideSuspended ? (
              <>
                <Eye className="h-4 w-4" />
                Afficher les suspendus ({suspendedCount})
              </>
            ) : (
              <>
                <EyeOff className="h-4 w-4" />
                Masquer les suspendus
              </>
            )}
          </Button>
        )}
      </div>

      {filterHelp[filter] && (
        <p className="rounded-lg border bg-white px-4 py-3 text-sm text-gray-600">
          {filterHelp[filter]}
        </p>
      )}

      {/* Table */}
      {filteredCreators.length === 0 ? (
        <div className="rounded-xl border bg-white p-12 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-gray-100 text-gray-600">
            <Users className="h-6 w-6" />
          </div>
          <h3 className="mb-2 text-lg font-semibold text-gray-900">
            Aucun créateur
          </h3>
          <p className="mx-auto max-w-sm text-gray-500">
            Aucun créateur ne correspond aux filtres sélectionnés.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="min-w-[1650px] w-full">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="px-6 py-4 text-left text-sm font-medium text-gray-500">
                  Créateur
                </th>
                <th
                  className="px-6 py-4 text-left text-sm font-medium text-gray-500"
                  title="Abonnement du créateur à Sublynk"
                >
                  Plan Sublynk
                </th>
                <th className="px-6 py-4 text-left text-sm font-medium text-gray-500">
                  <span className="flex items-center gap-1">
                    <MessageCircle className="h-4 w-4" />
                    Channels
                  </span>
                </th>
                <th className="px-6 py-4 text-left text-sm font-medium text-gray-500">
                  <span className="flex items-center gap-1">
                    <UserCheck className="h-4 w-4" />
                    Prospects
                  </span>
                </th>
                <th
                  className="px-4 py-4 text-left text-sm font-medium text-gray-500"
                  title="Parcours de paiement commencés, terminés ou non"
                >
                  <span className="flex items-center gap-1">
                    <Clock className="h-4 w-4" />
                    Checkouts
                  </span>
                </th>
                <th
                  className="px-4 py-4 text-left text-sm font-medium text-gray-500"
                  title="Personnes ayant réalisé au moins un paiement confirmé"
                >
                  <span className="flex items-center gap-1">
                    <Users className="h-4 w-4" />
                    Payants
                  </span>
                </th>
                <th className="px-4 py-4 text-left text-sm font-medium text-gray-500">
                  <span className="flex items-center gap-1">
                    <CreditCard className="h-4 w-4" />
                    Abos actifs
                  </span>
                </th>
                <th
                  className="px-4 py-4 text-left text-sm font-medium text-gray-500"
                  title="Nombre total de paiements confirmés"
                >
                  <span className="flex items-center gap-1">
                    <CheckCircle className="h-4 w-4" />
                    Ventes
                  </span>
                </th>
                <th
                  className="px-4 py-4 text-left text-sm font-medium text-purple-700"
                  title="Commission Sublynk nette sur les 30 derniers jours"
                >
                  <span className="flex items-center gap-1">
                    <Coins className="h-4 w-4" />
                    Commission 30 j
                  </span>
                </th>
                <th className="px-6 py-4 text-left text-sm font-medium text-gray-500">
                  <span className="flex items-center gap-1">
                    <Activity className="h-4 w-4" />
                    Santé
                  </span>
                </th>
                <th
                  className="px-6 py-4 text-left text-sm font-medium text-gray-500"
                  title="Dernière connexion ou dernière visite avec une session déjà ouverte"
                >
                  Dernière connexion
                </th>
                <th className="px-6 py-4 text-left text-sm font-medium text-gray-500">
                  Inscrit le
                </th>
                <th className="px-6 py-4 text-right text-sm font-medium text-gray-500">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredCreators.map((creator) => {
                const status = creator.platformStatus
                  ? statusConfig[creator.platformStatus] ||
                    statusConfig.CANCELED
                  : null;
                const StatusIcon = status?.icon;

                return (
                  <tr
                    key={creator.id}
                    className="border-b transition-colors last:border-0 hover:bg-gray-50"
                  >
                    <td className="px-6 py-4">
                      <div className="space-y-1">
                        <Link
                          href={`/admin/creators/${creator.id}`}
                          className="flex items-center gap-2 font-medium text-gray-900 hover:text-purple-600"
                        >
                          <Building2 className="h-4 w-4 text-gray-400" />
                          {creator.name}
                        </Link>
                        <div className="flex items-center gap-2 text-sm text-gray-500">
                          <Mail className="h-3.5 w-3.5 text-gray-400" />
                          {creator.ownerEmail || creator.billingEmail}
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      {creator.suspendedAt ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
                          <Ban className="h-3 w-3" />
                          Suspendu
                        </span>
                      ) : creator.platformPlan ? (
                        <div className="space-y-1">
                          <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-700">
                            {creator.platformPlan}
                          </span>
                          {creator.paymentRisk?.isAtRisk ? (
                            <span className="flex items-center gap-1 text-xs bg-orange-100 text-orange-700 rounded-full px-2 py-0.5 w-fit">
                              <AlertTriangle className="h-3 w-3" />
                              {creator.paymentRisk.daysUntilBlock === 0
                                ? "Blocage imminent"
                                : `Blocage dans ${creator.paymentRisk.daysUntilBlock}j`}
                            </span>
                          ) : status && StatusIcon ? (
                            <span
                              className={`flex items-center gap-1 text-xs ${status.className} rounded-full px-2 py-0.5 w-fit`}
                            >
                              <StatusIcon className="h-3 w-3" />
                              {status.label}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-sm text-gray-400">
                          {creator.saasActive ? "Legacy" : "Aucun"}
                        </span>
                      )}
                      {creator.sellingBlockers.map((blocker) => (
                        <span
                          key={blocker}
                          className="mt-1 flex w-fit items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600"
                        >
                          <XCircle className="h-3 w-3" />
                          {blockerLabels[blocker]}
                        </span>
                      ))}
                    </td>
                    <td className="px-6 py-4">
                      <span
                        className={`text-sm font-medium ${
                          creator.channelsCount > 0
                            ? "text-gray-900"
                            : "text-gray-400"
                        }`}
                      >
                        {creator.channelsCount}
                      </span>
                    </td>
                    <td
                      className="px-6 py-4"
                      title="Contacts identifiés sans paiement confirmé"
                    >
                      <span
                        className={`text-sm font-medium ${
                          creator.prospectsCount > 0
                            ? "text-orange-600"
                            : "text-gray-400"
                        }`}
                      >
                        {creator.prospectsCount}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <span
                        className={`text-sm font-medium ${
                          creator.checkoutsStartedCount > 0
                            ? "text-gray-900"
                            : "text-gray-400"
                        }`}
                      >
                        {creator.checkoutsStartedCount}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <span
                        className={`text-sm font-medium ${
                          creator.payingCustomersCount > 0
                            ? "text-green-600"
                            : "text-gray-400"
                        }`}
                      >
                        {creator.payingCustomersCount}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <span
                        className={`text-sm font-medium ${
                          creator.activeSubscriptionsCount > 0
                            ? "text-green-600"
                            : "text-gray-400"
                        }`}
                      >
                        {creator.activeSubscriptionsCount}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <span
                        className={`text-sm font-medium ${
                          creator.salesCount > 0
                            ? "text-green-600"
                            : "text-gray-400"
                        }`}
                      >
                        {creator.salesCount}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      {(() => {
                        const commission = commissionByCreator?.get(creator.id);
                        return (
                          <span
                            className={`text-sm font-semibold ${
                              commission ? "text-purple-700" : "text-gray-400"
                            }`}
                          >
                            {commissionByCreator === null
                              ? "—"
                              : formatCents(commission ?? 0)}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
                            creator.healthScore.level === "green"
                              ? "bg-green-100 text-green-700"
                              : creator.healthScore.level === "orange"
                                ? "bg-orange-100 text-orange-700"
                                : "bg-red-100 text-red-700"
                          }`}
                          title={
                            healthReasons(creator.healthScore).join("\n") ||
                            "Tout va bien"
                          }
                        >
                          {creator.healthScore.level === "green" && "🟢"}
                          {creator.healthScore.level === "orange" && "🟠"}
                          {creator.healthScore.level === "red" && "🔴"}
                          {creator.healthScore.score}%
                        </span>
                      </div>
                      {healthReasons(creator.healthScore)[0] && (
                        <p className="mt-1 max-w-[180px] text-xs text-gray-500">
                          {healthReasons(creator.healthScore)[0]}
                        </p>
                      )}
                    </td>
                    <td className="px-6 py-4">
                      {creator.healthScore.lastLoginAt ? (
                        <>
                          <p className="text-sm text-gray-900">
                            {formatDate(creator.healthScore.lastLoginAt)}
                          </p>
                          <p
                            className={`text-xs ${
                              loginRecencyText[
                                creator.healthScore.factors.loginRecency
                              ]
                            }`}
                          >
                            {formatDaysAgo(creator.healthScore.daysSinceLogin)}
                          </p>
                        </>
                      ) : (
                        <span className="text-sm text-gray-400">Jamais</span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-600">
                      {formatDate(creator.createdAt)}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0"
                            disabled={actionLoading === creator.id}
                          >
                            {actionLoading === creator.id ? (
                              <div className="h-4 w-4 animate-spin rounded-full border-2 border-purple-600 border-t-transparent" />
                            ) : (
                              <MoreHorizontal className="h-4 w-4" />
                            )}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem asChild>
                            <Link href={`/admin/creators/${creator.id}`}>
                              <ExternalLink className="mr-2 h-4 w-4" />
                              Voir détails
                            </Link>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          {creator.suspendedAt ? (
                            <DropdownMenuItem
                              onClick={() => handleUnsuspend(creator)}
                              className="text-green-600 focus:text-green-600"
                            >
                              <PlayCircle className="mr-2 h-4 w-4" />
                              Réactiver
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              onClick={() => handleSuspend(creator)}
                              className="text-red-600 focus:text-red-600"
                            >
                              <Ban className="mr-2 h-4 w-4" />
                              Suspendre
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <SuspendOrganizationDialog
        open={creatorToSuspend !== null}
        organizationName={creatorToSuspend?.name ?? ""}
        isLoading={actionLoading === creatorToSuspend?.id}
        onOpenChange={(open) => {
          if (!open) setCreatorToSuspend(null);
        }}
        onConfirm={confirmSuspend}
      />
    </div>
  );
}
