import * as React from "react";
import { Badge } from "@/components/atoms/badge";
import { cn } from "@/utils";
import type { OrbBadgeMeta } from "@/orbs/orb-metrics";

function OrbStatusDot({
  connection,
  className,
}: {
  connection: OrbBadgeMeta["connection"];
  className?: string;
}) {
  const dotClass =
    connection === "connected"
      ? "bg-emerald-500"
      : connection === "created"
        ? "bg-amber-500"
        : "bg-muted-foreground/40";
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-2 shrink-0 rounded-full", dotClass, className)}
    />
  );
}

function OrbModeBadge({
  mode,
  label,
  className,
}: {
  mode: OrbBadgeMeta["mode"];
  label: string;
  className?: string;
}) {
  const modeClass =
    mode === "live"
      ? "border-emerald-500/30 text-emerald-700 dark:text-emerald-400"
      : "border-border text-muted-foreground";

  return (
    <Badge variant="outline" className={cn("font-normal", modeClass, className)}>
      {label}
    </Badge>
  );
}

function OrbConnectionBadge({
  connection,
  label,
  className,
}: {
  connection: OrbBadgeMeta["connection"];
  label: string;
  className?: string;
}) {
  const textClass =
    connection === "connected"
      ? "text-foreground"
      : connection === "created"
        ? "text-amber-700 dark:text-amber-400"
        : "text-muted-foreground";

  return (
    <Badge
      variant="outline"
      className={cn("gap-1.5 font-normal", textClass, className)}
    >
      <OrbStatusDot connection={connection} />
      {label}
    </Badge>
  );
}

/** Quiet, restrained mode + connection badges for orb detail headers. */
function OrbBadges({
  meta,
  className,
}: {
  meta: OrbBadgeMeta;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <OrbConnectionBadge connection={meta.connection} label={meta.connectionLabel} />
      <OrbModeBadge mode={meta.mode} label={meta.modeLabel} />
    </div>
  );
}

export { OrbBadges, OrbModeBadge, OrbConnectionBadge, OrbStatusDot };
