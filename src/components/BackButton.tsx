"use client";

import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";

/**
 * Added 2026-12-06 per the user's explicit request for a way back on the
 * crop drill-down pages (commodity-prices/[commodity],
 * production-conditions/[commodity], briefing/[commodity]) — these are a
 * level below the list pages AppShell's persistent nav already reaches, so
 * unlike DomainPageHeader's own removed "← GIC Home" link (see that file's
 * 2026-11-25 comment: redundant once every page has a nav item), a
 * page-local way back here is a genuine, non-redundant affordance: AppShell
 * can get you to "Produce prices" in one click, but not back to the exact
 * crop list scroll position, and it has no entry at all for the briefing
 * page.
 *
 * Prefers real browser back (router.back()) so it returns to wherever the
 * user actually came from — the price detail page, the stats detail page,
 * or a shared/bookmarked link's referring page — rather than guessing one
 * fixed destination. Falls back to fallbackHref only when there's no prior
 * entry in this tab's history (a fresh tab, a bookmarked/shared link
 * opened directly), where router.back() would otherwise leave the app
 * entirely.
 */
export function BackButton({ fallbackHref, label = "Back" }: { fallbackHref: string; label?: string }) {
  const router = useRouter();

  function handleClick() {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push(fallbackHref);
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      className="flex items-center gap-1 rounded-md px-1.5 py-1 text-sm font-medium text-brand-ink-soft hover:bg-brand-grey-green/40 hover:text-brand-ink"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {label}
    </button>
  );
}
