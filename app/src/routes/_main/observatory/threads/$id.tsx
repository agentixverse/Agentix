import { createFileRoute, Link } from "@tanstack/react-router";
import { PAGE_CARD, PAGE_CONTAINER } from "@/components/molecules/page-header";
import * as React from "react";

import { useParams } from "@/hooks/navigation";
import { Button } from "@/components/atoms/button";
import { Badge } from "@/components/atoms/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/atoms/card";
import { useThreads, useThread, useTrustThread, useDeclineThread, useRevokeThread } from "@/api/hooks/use-threads";
import { describeInstall, trustBlocked, revokeBlocked, waitingLine, versionOlder } from "@/threads/install";
import { useQueryClient } from "@tanstack/react-query";

export const Route = createFileRoute("/_main/observatory/threads/$id")({
  component: InstallPage,
});

/**
 * The install screen (9.2d): one release, line by line. What the user sees
 * before deciding (docs/reference/threads/trust.mdx, Step "Trust"): the
 * account sentence, each capability's "what the user sees at install" line,
 * the rooms it listens to and the tools it calls, the addresses it "says it
 * talks to" (hosts.mdx rule 3 — never "can only"), who holds the keys, the
 * panels and journal types it adds, the scan's flags and what it did not
 * check, and whether an update waits for this user.
 *
 * Buttons decide, and each decision writes its own write:
 *   - Trust (state `scanned`) → POST /threads/:id/trust; Declining is final
 *     (trust.mdx rule 3).
 *   - Revoke (while it still has trust) → POST /threads/:id/revoke, which is
 *     a kill: nothing new opens through it (kill-switch, "revoking trust").
 * The host is the machine behind every refusal; its sentence is shown
 * verbatim, never rewritten here.
 */
function InstallPage() {
  const params = useParams();
  const hash = params.id as string;
  const thread = useThread(hash);
  const registry = useThreads();
  const trust = useTrustThread();
  const decline = useDeclineThread();
  const revoke = useRevokeThread();
  const queryClient = useQueryClient();

  const [message, setMessage] = React.useState<string | null>(null);

  const data = thread.status === "ready" ? thread.data : null;

  const installedNewer =
    !!data &&
    (registry.status === "ready" ? registry.data : []).some(
      (r) => r.name === data.name && r.state === "installed" && versionOlder(data.version, r.version)
    );

  if (thread.status === "loading") {
    return <p className="p-6 text-sm text-muted-foreground">Loading thread…</p>;
  }
  if (thread.status === "error") {
    return (
      <div className="p-6 space-y-3">
        <p className="text-sm text-destructive">{thread.message}</p>
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" onClick={thread.retry}>
            Retry
          </Button>
          <Link to="/observatory/threads" className="text-sm underline underline-offset-4">
            Back to threads
          </Link>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="p-6">
        <h1 className="text-lg font-semibold">No release with that id</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          This release is not served by the registry right now. The host serves
          the releases it knows under GET /threads.
        </p>
        <Link to="/observatory/threads" className="mt-4 inline-block text-sm underline underline-offset-4">
          Back to threads
        </Link>
      </div>
    );
  }

  const view = describeInstall(data);
  const trustBlock = trustBlocked({ state: data.state, installedNewer }) ?? (data.state !== "scanned" ? "Not waiting for trust." : null);
  const revokeBlock = revokeBlocked(data);

  const run = (label: string, fn: () => Promise<unknown>) => {
    setMessage(null);
    fn()
      .then(() => {
        setMessage(label);
        void queryClient.invalidateQueries({ queryKey: ["thread-registry"] });
      })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        setMessage(`${label} refused: ${msg}`);
      });
  };

  return (
    <div className={PAGE_CONTAINER} data-testid="install-screen" data-thread-id={data.hash}>
      <Link to="/observatory/threads" className="text-sm underline underline-offset-4">
        ← Threads
      </Link>

      <header className="mt-2 mb-6">
        <h1 className="text-xl font-semibold">
          Install {data.name} <span className="text-muted-foreground">v{data.version}</span>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="waiting-line">
          {waitingLine(data)}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Badge variant="outline">{data.kind}</Badge>
          <Badge variant="outline">{data.state}</Badge>
          {data.trusted_by ? <Badge variant="outline">trusted by {data.trusted_by}</Badge> : null}
          <span className="font-mono text-xs text-muted-foreground break-all">{data.hash}</span>
        </div>
      </header>

      {message ? (
        <p className="mb-4 rounded-md border p-3 text-sm" data-testid="install-message">
          {message}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Account</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">{view.account}</CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">What it does</CardTitle>
              <CardDescription>One line per capability it declares.</CardDescription>
            </CardHeader>
            <CardContent>
              {view.things.length ? (
                <ul className="flex flex-col gap-1 text-sm">
                  {view.things.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">It declares no capabilities.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Rooms it listens to</CardTitle>
            </CardHeader>
            <CardContent>
              {view.rooms.length ? (
                <ul className="flex flex-col gap-1 font-mono text-xs">
                  {view.rooms.map((room) => (
                    <li key={room}>{room}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">It listens to no rooms.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Tools it calls</CardTitle>
            </CardHeader>
            <CardContent>
              {view.calls.length ? (
                <ul className="flex flex-col gap-1 font-mono text-xs">
                  {view.calls.map((call) => (
                    <li key={call}>{call}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">It calls no tools.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Panels it adds</CardTitle>
            </CardHeader>
            <CardContent>
              {view.panels.length ? (
                <ul className="flex flex-col gap-1 text-sm">
                  {view.panels.map((panel) => (
                    <li key={panel}>{panel}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">It adds no panels.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Journal types it adds</CardTitle>
            </CardHeader>
            <CardContent>
              {view.journalTypes.length ? (
                <ul className="flex flex-col gap-1 font-mono text-xs">
                  {view.journalTypes.map((type) => (
                    <li key={type}>{type}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">It adds no journal types.</p>
              )}
            </CardContent>
          </Card>
        </section>

        <section className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Addresses it says it talks to</CardTitle>
              <CardDescription>
                It says it talks to these addresses. It is not limited to them.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {view.hosts.length ? (
                <ul className="flex flex-col gap-1 font-mono text-xs">
                  {view.hosts.map((host) => (
                    <li key={host}>{host}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">It says nothing — it reaches nothing of its own.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Who holds the keys</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">{view.keys}</CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Permissions</CardTitle>
            </CardHeader>
            <CardContent>
              {data.permissions.length ? (
                <ul className="flex flex-wrap gap-1">
                  {data.permissions.map((permission) => (
                    <li key={permission}>
                      <Badge variant="outline" className="font-mono">{permission}</Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">None.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Scan</CardTitle>
              <CardDescription>
                {view.scan ? "What the scan flagged, and what it did not check." : "Not scanned."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm">
              {view.scan && view.scan.flagged.length ? (
                <div>
                  <p className="text-xs font-medium tracking-wide uppercase text-muted-foreground">Flagged</p>
                  <ul className="mt-1 flex flex-col gap-1 font-mono text-xs text-destructive">
                    {view.scan.flagged.map((flag) => (
                      <li key={flag}>{flag}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {view.scan && view.scan.notChecked.length ? (
                <div>
                  <p className="text-xs font-medium tracking-wide uppercase text-muted-foreground">Not checked</p>
                  <ul className="mt-1 flex flex-col gap-1 font-mono text-xs">
                    {view.scan.notChecked.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {view.scan && view.scan.flagged.length === 0 ? (
                <p className="text-sm text-muted-foreground">The scan flagged nothing.</p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Decide</CardTitle>
              <CardDescription>
                {data.state === "scanned"
                  ? "A release this scanned is waiting for you. Declining is final."
                  : data.state === "revoked" || data.state === "declined"
                    ? "This release is settled. Nothing to decide."
                    : "This release is trusted. Revoking takes the trust away."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                {data.state === "scanned" ? (
                  <>
                    <Button
                      disabled={trust.isPending || trustBlock !== null}
                      onClick={() => run(`Trusted ${data.name} ${data.version}.`, () => trust.mutateAsync(data.hash))}
                    >
                      Trust
                    </Button>
                    <Button
                      variant="outline"
                      disabled={decline.isPending}
                      onClick={() => run(`Declined ${data.name} ${data.version} — that is final.`, () => decline.mutateAsync(data.hash))}
                    >
                      Decline
                    </Button>
                  </>
                ) : null}
                {revokeBlock === null ? (
                  <Button
                    variant="destructive"
                    disabled={revoke.isPending}
                    onClick={() => run(`Trust revoked in ${data.name} ${data.version}.`, () => revoke.mutateAsync(data.hash))}
                  >
                    Revoke trust
                  </Button>
                ) : null}
              </div>
              {trustBlock && data.state === "scanned" ? (
                <p className="text-sm text-muted-foreground" data-testid="trust-blocked">
                  {trustBlock}
                </p>
              ) : null}
              {view.waiting.length ? (
                <div>
                  <p className="text-xs font-medium tracking-wide uppercase text-muted-foreground">Waiting on</p>
                  <ul className="mt-1 flex flex-col gap-1 text-xs">
                    {view.waiting.map((w) => (
                      <li key={w.orb_id}>
                        Orb {w.orb_id}: {w.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </section>
      </div>

      {/* Release history: every hash of this name the tradespace knows (GET /threads). */}
      <section className={PAGE_CARD} data-testid="release-history">
        <h2 className="font-outfit text-lg font-semibold tracking-tight">Release history</h2>
        <ul className="mt-3 divide-y divide-border/60">
          {(registry.status === "ready" ? registry.data : [])
            .filter((r) => r.name === data.name)
            .map((r) => (
              <li key={r.hash} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <Link
                  to="/observatory/threads/$id"
                  params={{ id: r.hash }}
                  className={r.hash === data.hash ? "font-medium" : "hover:text-primary"}
                >
                  v{r.version}
                </Link>
                <Badge variant="outline" className="text-[10px]">
                  {r.state}
                </Badge>
                <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{r.hash}</span>
              </li>
            ))}
        </ul>
      </section>
    </div>
  );
}
