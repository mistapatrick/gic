import { isFeatureEnabled } from "@/lib/feature-flags";
import { DomainPageHeader } from "@/components/DomainPageHeader";
import { DomainComingSoon } from "@/components/DomainComingSoon";
import { DomainCardErrorBoundary } from "@/components/DomainCardErrorBoundary";
import { ProductionConditionDetailView } from "@/components/ProductionConditionDetailView";

export const revalidate = 60;

interface PageParams {
  commodity: string;
}

/**
 * Detail page a Produce Stats list row links to (see
 * ProductionConditionsCard.tsx's ProductionConditionListRow) — the missing
 * half of the redesign round starting 2026-12-04's "drill-down list +
 * detail page" architecture (see claude/gic-phase-1-build-plan.md). Mirrors
 * commodity-prices/[commodity]/page.tsx exactly in shape.
 */
export default async function ProductionConditionDetailPage({
  params,
}: {
  params: Promise<PageParams>;
}) {
  const { commodity: encodedCommodity } = await params;
  const commodity = decodeURIComponent(encodedCommodity);
  const enabled = await isFeatureEnabled("production_conditions");

  return (
    <div className="min-h-screen bg-brand-white">
      <DomainPageHeader title={commodity} backHref="/production-conditions" backLabel="Produce stats" />
      <main className="mx-auto max-w-4xl px-4 py-8 lg:px-8">
        {enabled ? (
          <DomainCardErrorBoundary domainLabel="Production conditions">
            <ProductionConditionDetailView commodity={commodity} />
          </DomainCardErrorBoundary>
        ) : (
          <DomainComingSoon domainLabel="Produce stats" />
        )}
      </main>
    </div>
  );
}
