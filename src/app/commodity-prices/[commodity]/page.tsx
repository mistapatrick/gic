import { isFeatureEnabled } from "@/lib/feature-flags";
import { DomainPageHeader } from "@/components/DomainPageHeader";
import { DomainComingSoon } from "@/components/DomainComingSoon";
import { DomainCardErrorBoundary } from "@/components/DomainCardErrorBoundary";
import { CommodityPriceDetailView } from "@/components/CommodityPriceDetailView";

export const revalidate = 60;

interface PageParams {
  commodity: string;
}

/**
 * Detail page a Produce Prices list row links to (see
 * CommodityPricesCard.tsx's CommodityPriceListRow) — the missing half of
 * the redesign round starting 2026-12-04's "drill-down list + detail page"
 * architecture (see claude/gic-phase-1-build-plan.md). Mirrors
 * production-conditions/[commodity]/page.tsx exactly in shape.
 */
export default async function CommodityPriceDetailPage({
  params,
}: {
  params: Promise<PageParams>;
}) {
  const { commodity: encodedCommodity } = await params;
  const commodity = decodeURIComponent(encodedCommodity);
  const enabled = await isFeatureEnabled("commodity_prices");

  return (
    <div className="min-h-screen bg-brand-white">
      <DomainPageHeader title={commodity} backHref="/commodity-prices" backLabel="Produce prices" />
      <main className="mx-auto max-w-4xl px-4 py-8 lg:px-8">
        {enabled ? (
          <DomainCardErrorBoundary domainLabel="Commodity prices">
            <CommodityPriceDetailView commodity={commodity} />
          </DomainCardErrorBoundary>
        ) : (
          <DomainComingSoon domainLabel="Produce prices" />
        )}
      </main>
    </div>
  );
}
