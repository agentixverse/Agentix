import type * as React from "react";

import { cn } from "@/utils";

/** The page container every observatory page shares (taken from the Orbs page). */
export const PAGE_CONTAINER = "mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-8";

/** The card surface the observatory pages share (Orbs-style: rounded-2xl, ring, no hard border). */
export const PAGE_CARD = "rounded-2xl bg-card p-5 text-card-foreground ring-1 ring-inset ring-border shadow-[0_1px_2px_rgba(0,0,0,0.04)]";

/** One editorial page header: title, subtitle, optional action on the right (the Orbs page header). */
export function PageHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-end justify-between gap-4", className)}>
      <div className="space-y-1">
        <h1 className="font-outfit text-3xl font-semibold tracking-tight text-balance">{title}</h1>
        {subtitle ? <p className="text-sm text-muted-foreground text-pretty">{subtitle}</p> : null}
      </div>
      {action}
    </header>
  );
}
