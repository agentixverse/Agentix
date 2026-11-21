import { createFileRoute } from "@tanstack/react-router";
import { Boxes, Check, Puzzle } from "lucide-react";
import * as React from "react";

import { useThreadRegistry } from "@/api/hooks/use-thread-registry";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import { Badge } from "@/components/atoms/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/atoms/card";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/observatory/threads")({
  component: ThreadsPage,
});

/**
 * Threads — the extension marketplace.
 *
 * Threads are how agentix grows: a thread ships tools the agent can call, and
 * (per the strategy model §4) those tools become blocks in the strategy
 * editor. So this page is the honest picture of what the tradespace can
 * currently do.
 *
 * ── Installed vs available, honestly ─────────────────────────────────────
 * Everything the registry returns today is LOCAL — discovered from `threads/`
 * at boot and every five minutes. The remote GitHub registry does not exist
 * yet (its 404 is a known, by-design degradation). So rather than fake a
 * marketplace with an "Install" button that has nothing to install from, the
 * page says exactly that: these are installed, and browsing for more is not
 * available yet. An empty state that lies about a coming feature is worse than
 * one that names it.
 */
function ThreadsPage() {
  const registry = useThreadRegistry();
  const threads = registry.data ?? [];
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  const selected =
    threads.find((thread) => thread.hash === selectedId) ?? threads[0] ?? null;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">Threads</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Threads extend the tradespace — networks to trade on, venues to trade
          at, and the tools your agent and strategies can call.
        </p>
      </header>

      {registry.isLoading && (
        <p className="text-muted-foreground text-sm">Loading threads…</p>
      )}

      {registry.isError && (
        <Card className="border-destructive/40 border-dashed">
          <CardHeader>
            <CardTitle className="text-base">
              Could not read the thread registry
            </CardTitle>
            <CardDescription>
              The host answered with an error. Installed threads still run — this
              page just cannot list them right now.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {!registry.isLoading && threads.length === 0 && (
        <Card className="border-dashed">
          <CardHeader>
            <CardTitle className="text-base">No threads installed</CardTitle>
            <CardDescription>
              Threads are discovered from the local <code>threads/</code> folder
              at startup and every five minutes.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {threads.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-[20rem_1fr] lg:items-start">
          <section className="flex flex-col gap-3">
            <h2 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              Installed · {threads.length}
            </h2>
            <ul className="flex flex-col gap-2" data-testid="thread-list">
              {threads.map((thread) => (
                <li key={thread.hash}>
                  <button
                    type="button"
                    data-thread-id={thread.hash}
                    data-active={thread.hash === selected?.hash}
                    onClick={() => setSelectedId(thread.hash)}
                    className={cn(
                      "w-full rounded-lg border p-3 text-left transition-colors",
                      thread.hash === selected?.hash
                        ? "border-foreground/25 bg-accent/40"
                        : "hover:bg-accent/20"
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Puzzle className="size-4 shrink-0" />
                      <span className="text-sm font-medium">{thread.name}</span>
                      <Badge variant="outline" className="ml-auto text-[10px]">
                        v{thread.version}
                      </Badge>
                    </span>
                    <span className="text-muted-foreground mt-1 block text-xs">
                      {thread.kind} · {thread.hosts.join(", ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            {/*
              The remote-registry story, stated rather than mocked up.
            */}
            <Card className="border-dashed">
              <CardHeader>
                <CardTitle className="text-sm">Browse for more</CardTitle>
                <CardDescription className="text-xs">
                  A public thread registry is not available yet. Today, threads
                  are installed by placing them in the local{" "}
                  <code>threads/</code> folder.
                </CardDescription>
              </CardHeader>
            </Card>
          </section>

          {selected && <ThreadDetail thread={selected} />}
        </div>
      )}
    </div>
  );
}

/**
 * Manifest data, as served. Only fields the AGX manifest actually carries are
 * rendered — no placeholder rows for things a thread never declared.
 */
function ThreadDetail({ thread }: { thread: ThreadRelease }) {
  // 9.1b P2: the release row carries hosts/permissions/capabilities (not the
  // old manifest's endpoints/storage/author, which no longer arrive).
  const endpoints = [] as [string, string][];
  const storage = [] as [string, string][];

  return (
    <Card data-testid="thread-detail" data-thread-id={thread.hash}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {thread.name}
          <Badge variant="outline">{thread.kind}</Badge>
          <Badge variant="outline" className="gap-1">
            <Check className="size-3" /> installed
          </Badge>
        </CardTitle>
        <CardDescription>
          {thread.account ? `Account ${thread.account}` : "An installed release."}
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-5 text-sm">
        <Field label="Version">{thread.version}</Field>
        <Field label="Kind">
          <Badge variant="outline">{thread.kind}</Badge>
        </Field>

        <Field label="State">
          <Badge variant="outline">{thread.state}</Badge>
        </Field>

        {thread.hosts.length ? (
          <Field label="Hosts">
            <div className="flex flex-wrap gap-1">
              {thread.hosts.map((host: string) => (
                <Badge key={host} variant="outline">
                  {host}
                </Badge>
              ))}
            </div>
          </Field>
        ) : null}

        {thread.permissions.length ? (
          <Field label="Permissions">
            <div className="flex flex-wrap gap-1">
              {thread.permissions.map((permission: string) => (
                <Badge key={permission} variant="outline" className="font-mono">
                  {permission}
                </Badge>
              ))}
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              What this thread is allowed to reach. Storage is isolated per
              thread.
            </p>
          </Field>
        ) : null}

        {thread.capabilities ? (
          <Field label="Capabilities">
            <div className="text-xs text-muted-foreground">
              {Object.entries(thread.capabilities).map(([k, v]) => (
                <span key={k} className="mr-2">{k}: {String(v)}</span>
              ))}
            </div>
          </Field>
        ) : null}

        {endpoints.length > 0 && (
          <Field label="Endpoints">
            <ul className="flex flex-col gap-0.5 font-mono text-xs">
              {endpoints.map(([name, path]) => (
                <li key={name}>
                  <span className="text-muted-foreground">{name}</span> {String(path)}
                </li>
              ))}
            </ul>
          </Field>
        )}

        {storage.length > 0 && (
          <Field label="Storage">
            <ul className="flex flex-col gap-0.5 text-xs">
              {storage.map(([key, description]) => (
                <li key={key}>
                  <span className="font-mono">{key}</span> —{" "}
                  <span className="text-muted-foreground">
                    {String(description)}
                  </span>
                </li>
              ))}
            </ul>
          </Field>
        )}

        {/*
          Config editing is deliberately absent rather than stubbed: the
          registry's `config_json` is thread-owned initialization state (cached
          assets, RPC wiring), not user preferences, and there is no endpoint to
          write it. A disabled "Edit config" button would imply a feature that
          was never designed.
        */}
        <div className="text-muted-foreground flex items-start gap-2 border-t pt-4 text-xs">
          <Boxes className="mt-0.5 size-4 shrink-0" />
          <p>
            Thread configuration is managed by the thread itself at
            initialization. Per-orb settings live on the orb.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
        {label}
      </span>
      <div>{children}</div>
    </div>
  );
}
