import { NetworkSkeleton } from "@/components/NetworkState";

export default function WalletLoading() {
  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-[480px]" aria-busy="true" aria-live="polite">
        <div className="app-hero rounded-[2rem] p-6">
          <div className="h-3.5 w-40 animate-pulse rounded bg-[color:var(--hero-divider)]" />
          <div className="mt-2 h-9 w-56 animate-pulse rounded bg-[color:var(--hero-divider)]" />
          <div className="mt-4 flex flex-wrap gap-2">
            <div className="h-11 w-36 animate-pulse rounded-xl bg-[color:var(--hero-chip-bg)]" />
            <div className="h-11 w-28 animate-pulse rounded-xl bg-[color:var(--hero-chip-bg)]" />
            <div className="h-11 w-28 animate-pulse rounded-xl bg-[color:var(--hero-chip-bg)]" />
          </div>
        </div>
        <div className="mt-6 space-y-2">
          <div className="h-3 w-20 animate-pulse rounded bg-app-inset" />
          <div className="h-5 w-32 animate-pulse rounded bg-app-inset" />
        </div>
        <div className="mt-3">
          <NetworkSkeleton rows={5} />
        </div>
      </div>
    </div>
  );
}