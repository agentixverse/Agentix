import { createFileRoute, Link } from "@tanstack/react-router";
import { Puzzle } from "lucide-react";
import * as React from "react";

import { useThreadRegistry } from "@/api/hooks/use-thread-registry";
import { Badge } from "@/components/atoms/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/atoms/card";

export const Route = createFileRoute("/_main/observatory/threads/")({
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

      {!registry.isLoading && !registry.isError && threads.length === 0 && (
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
        <section className="flex flex-col gap-3">
            <h2 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              Installed · {threads.length}
            </h2>
            <ul className="flex flex-col gap-2" data-testid="thread-list">
              {threads.map((thread) => (
                <li key={thread.hash}>
                  {/* One row per release, opening its install screen (9.2d):
                      the scan and what it did not check, the capabilities,
                      the rooms listened and tools called, the addresses the
                      thread says it talks to, and who holds the keys — then
                      Trust / Decline / Revoke. */}
                  <Link
                    to="/observatory/threads/$id"
                    params={{ id: thread.hash }}
                    data-testid="thread-row"
                    data-thread-id={thread.hash}
                    className="block w-full rounded-lg border p-3 text-left transition-colors hover:bg-accent/20"
                  >
                    <span className="flex items-center gap-2">
                      <Puzzle className="size-4 shrink-0" />
                      <span className="text-sm font-medium">{thread.name}</span>
                      <Badge variant="outline" className="ml-auto text-[10px]">
                        {thread.state}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        v{thread.version}
                      </Badge>
                    </span>
                    <span className="text-muted-foreground mt-1 block text-xs">
                      {thread.hosts.length > 0
                        ? `${thread.kind} · ${thread.hosts.join(", ")}`
                        : thread.kind}
                    </span>
                  </Link>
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
      )}
    </div>
  );
}

