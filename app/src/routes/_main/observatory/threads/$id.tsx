import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, ExternalLink, FileText, KeyRound, MoreHorizontal, ShieldAlert, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { getApiErrorDetail, getApiErrorMessage } from "@/api/client";
import { useSectors } from "@/api/hooks/use-sectors";
import {
  getDataThreadCredentialFields,
  isDataThreadWithCredentials,
  useDeleteInstanceSecret,
  useInstallSectorThread,
  useInstanceSecrets,
  usePutInstanceSecret,
  useSectorThreads,
  useUninstallSectorThread,
} from "@/api/hooks/use-thread-registry";
import { useDeclineThread, useRevokeThread, useThread, useThreadDocs, useThreads, useTrustThread } from "@/api/hooks/use-threads";
import { Button } from "@/components/atoms/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/atoms/dropdown-menu";
import { Skeleton } from "@/components/atoms/skeleton";
import { InstanceConsumersPanel } from "@/components/strategy-builder/wiring-inspector";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { PAGE_CONTAINER } from "@/components/molecules/page-header";
import { ThreadIcon } from "@/components/threads/thread-icon";
import { ThreadMarkdown } from "@/components/threads/thread-markdown";
import { useParams } from "@/hooks/navigation";
import { isNetworkAllowedInSector } from "@/orbs/orb-metrics";
import { useSectorStore } from "@/stores/sector-store";
import { CATEGORY_LABELS, displayName, generatedReadme, oneLine, shortHash } from "@/threads/catalog";
import { describeInstall, revokeBlocked, trustBlocked, versionOlder, waitingLine, type PublicRelease } from "@/threads/install";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/observatory/threads/$id")({
  component: ThreadPage,
});

/**
 * One thread's page (docs/reference/app/screens.mdx, "Threads"). Two voices, kept apart:
 *   - Details and Changelog are the author's words, from the release's README.md and CHANGELOG.md.
 *   - "What it can do" is Agentix's reading of the manifest, the same one the door enforces, so it can't drift
 *     from what the thread does.
 * Releases holds trust and the scan (docs/reference/threads/trust.mdx). Install acts on this sector; Trust,
 * Decline and Revoke act on this release, and the host's sentence is shown verbatim when it says no.
 */
function ThreadPage() {
  const params = useParams();
  const hash = params.id as string;
  const thread = useThread(hash);
  const registry = useThreads();
  const docs = useThreadDocs(hash);

  if (thread.status === "loading") {
    return (
      <div className={PAGE_CONTAINER} data-testid="thread-detail-skeleton">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <Skeleton className="size-14 shrink-0 rounded-2xl" />
            <div className="space-y-2">
              <Skeleton className="h-6 w-44" />
              <Skeleton className="h-4 w-72" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-24 rounded-lg" />
            <Skeleton className="size-9 rounded-lg" />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-20 rounded-md" />
          <Skeleton className="h-8 w-28 rounded-md" />
          <Skeleton className="h-8 w-20 rounded-md" />
        </div>
        <div className="space-y-3 pt-2">
          <Skeleton className="h-4 w-full max-w-xl" />
          <Skeleton className="h-4 w-full max-w-lg" />
          <Skeleton className="h-4 w-full max-w-md" />
        </div>
      </div>
    );
  }
  if (thread.status === "error") {
    return (
      <div className="space-y-3 p-8">
        <p className="text-sm text-destructive">{thread.message}</p>
        <Button size="sm" variant="outline" onClick={thread.retry}>
          Retry
        </Button>
      </div>
    );
  }
  const data = thread.data;
  if (!data) {
    return (
      <div className="p-8" data-testid="install-screen">
        <h1 className="text-lg font-semibold">No release with that id</h1>
        <p className="mt-1 text-sm text-muted-foreground">The host doesn't know this release. Pick a thread from the list.</p>
      </div>
    );
  }
  const release = data as unknown as PublicRelease;
  const history = (registry.status === "ready" ? registry.data : []).filter((r) => r.name === data.name) as unknown as PublicRelease[];
  return <ThreadView release={release} history={history} readme={docs.data?.readme ?? null} changelog={docs.data?.changelog ?? null} docsLoading={docs.isLoading} />;
}

function ThreadView({
  release,
  history,
  readme,
  changelog,
  docsLoading,
}: {
  release: PublicRelease;
  history: PublicRelease[];
  readme: string | null;
  changelog: string | null;
  docsLoading: boolean;
}) {
  const name = displayName(release);
  const showCredentials = isDataThreadWithCredentials(release);
  const [tab, setTab] = React.useState("details");
  React.useEffect(() => setTab("details"), [release.hash]);

  return (
    <div className={PAGE_CONTAINER} data-testid="install-screen" data-thread-id={release.hash}>
      <Header release={release} history={history} />

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_260px]">
        <Tabs value={tab} onValueChange={setTab} className="min-w-0">
          <TabsList className="w-fit" aria-label="Thread">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="can-do">What it can do</TabsTrigger>
            {showCredentials ? <TabsTrigger value="credentials">Credentials</TabsTrigger> : null}
            <TabsTrigger value="releases">Releases</TabsTrigger>
            {changelog ? <TabsTrigger value="changelog">Changelog</TabsTrigger> : null}
          </TabsList>

          <TabsContent value="details" className="pt-4">
            {docsLoading ? (
              <div className="space-y-3" data-testid="thread-docs-skeleton">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-4 w-full max-w-xl" />
                <Skeleton className="h-4 w-full max-w-lg" />
                <Skeleton className="h-4 w-full max-w-md" />
              </div>
            ) : readme ? (
              <>
                <Voice author={release.author ?? "its author"} />
                <ThreadMarkdown source={readme} />
              </>
            ) : (
              <>
                <Voice generated />
                <ThreadMarkdown source={generatedReadme(release)} />
              </>
            )}
          </TabsContent>
          <TabsContent value="can-do" className="pt-4">
            <CanDo release={release} />
          </TabsContent>
          {showCredentials ? (
            <TabsContent value="credentials" className="pt-4">
              <DataThreadCredentials release={release} />
            </TabsContent>
          ) : null}
          <TabsContent value="releases" className="pt-4">
            <Releases release={release} history={history} />
          </TabsContent>
          {changelog ? (
            <TabsContent value="changelog" className="pt-4">
              <ThreadMarkdown source={changelog} />
            </TabsContent>
          ) : null}
        </Tabs>

        <Information release={release} />
      </div>
    </div>
  );
}

/** Who wrote what the reader is looking at. */
function Voice({ generated, author }: { generated?: boolean; author?: string }) {
  if (author) {
    return (
      <p className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
        <FileText className="size-3" /> Written by {author}, in its README
      </p>
    );
  }
  return generated ? (
    <p className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
      <FileText className="size-3" /> This thread ships no README. Agentix wrote this from its manifest.
    </p>
  ) : (
    <p className="mb-5 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
      <BadgeCheck className="size-3" /> Read by Agentix from its manifest, the same one the door enforces
    </p>
  );
}

function Header({ release, history }: { release: PublicRelease; history: PublicRelease[] }) {
  const sectorId = useSectorStore((s) => s.activeSectorId);
  const sectorsState = useSectors();
  const activeSector = sectorsState.status === "ready" ? sectorsState.data.find((s) => s.id === sectorId) : undefined;
  const rows = useSectorThreads(sectorId).data ?? [];
  const row = rows.find((r) => r.name === release.name);
  const allowedInSector =
    activeSector?.mode === "live" && release.capabilities.simulated === true
      ? false
      : release.kind !== "network" || isNetworkAllowedInSector(release, activeSector?.mode);
  const showCredentials = isDataThreadWithCredentials(release);
  const instanceId = row?.instance_id ?? null;
  const secretsQuery = useInstanceSecrets(
    instanceId,
    showCredentials && sectorId !== null && Boolean(row?.installed),
  );
  const storedSecrets = secretsQuery.data?.secrets ?? [];
  const declaredFields = getDataThreadCredentialFields(row?.release ?? release);
  const credsConfigured =
    declaredFields.length > 0
      ? declaredFields.every((f) => storedSecrets.includes(f.name))
      : storedSecrets.length > 0;
  const install = useInstallSectorThread(sectorId);
  const uninstall = useUninstallSectorThread(sectorId);
  const trust = useTrustThread();
  const decline = useDeclineThread();
  const revoke = useRevokeThread();
  const queryClient = useQueryClient();
  const [message, setMessage] = React.useState<string | null>(null);
  const name = displayName(release);
  const installedNewer = history.some((r) => r.state === "installed" && versionOlder(release.version, r.version));
  const trustBlock = trustBlocked({ state: release.state, installedNewer });
  const revokeBlock = revokeBlocked(release);
  const sectorError = install.error ?? uninstall.error;

  const run = (label: string, fn: () => Promise<unknown>) => {
    setMessage(null);
    fn()
      .then(() => {
        setMessage(label);
        void queryClient.invalidateQueries({ queryKey: ["thread-registry"] });
        void queryClient.invalidateQueries({ queryKey: ["sector-threads"] });
      })
      .catch((e: unknown) => setMessage(`${label.replace(/\.$/, "")} refused: ${e instanceof Error ? e.message : String(e)}`));
  };

  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-5">
        <ThreadIcon name={release.name} label={name} icon={release.icon} size={72} className="shadow-sm" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-outfit text-2xl font-semibold tracking-tight text-balance">{name}</h1>
            <Tag>{release.kind === "network" ? "Network" : "Data"}</Tag>
            {release.capabilities.simulated === true ? <Tag>Simulated</Tag> : null}
            {showCredentials && sectorId !== null && row?.installed && !secretsQuery.isLoading && !secretsQuery.isError ? (
              <span
                data-testid="data-thread-credentials-status"
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
                  credsConfigured
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
                )}
              >
                <KeyRound className="size-3" />
                {credsConfigured ? "Credentials configured" : "Credentials needed"}
              </span>
            ) : null}
          </div>
          <p className="text-[14px] text-muted-foreground text-pretty">{oneLine(release)}</p>
          <p className="text-xs text-muted-foreground">
            {release.author ? `${release.author} · ` : ""}v{release.version} · <span className="font-mono">{release.name}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {release.state === "scanned" ? (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={decline.isPending}
                onClick={() => run(`Declined ${name} ${release.version}. That is final.`, () => decline.mutateAsync(release.hash))}
              >
                Decline
              </Button>
              <Button
                size="sm"
                disabled={trust.isPending || trustBlock !== null}
                onClick={() => run(`Trusted ${name} ${release.version}.`, () => trust.mutateAsync(release.hash))}
              >
                Trust
              </Button>
            </>
          ) : sectorId !== null && row ? (
            row.installed ? (
              <Button variant="outline" size="sm" disabled={uninstall.isPending} onClick={() => uninstall.mutate(release.name)}>
                Uninstall
              </Button>
            ) : allowedInSector ? (
              <Button size="sm" disabled={install.isPending} onClick={() => install.mutate(release.name)}>
                Install
              </Button>
            ) : (
              <Tag>{release.capabilities.simulated === true ? "Paper sectors only" : "Live sectors only"}</Tag>
            )
          ) : sectorId !== null && release.state === "installed" && !allowedInSector ? (
            <Tag>{release.capabilities.simulated === true ? "Paper sectors only" : "Live sectors only"}</Tag>
          ) : null}
          {revokeBlock === null ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-8" aria-label="More">
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  variant="destructive"
                  disabled={revoke.isPending}
                  onSelect={() => run(`Trust revoked in ${name} ${release.version}.`, () => revoke.mutateAsync(release.hash))}
                >
                  Revoke trust
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      {release.state !== "installed" ? (
        <p className="flex items-center gap-2 rounded-xl bg-amber-500/10 px-3.5 py-2.5 text-sm ring-1 ring-inset ring-amber-500/30" data-testid="waiting-line">
          <ShieldAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          {waitingLine(release)}
        </p>
      ) : null}
      {trustBlock && release.state === "scanned" ? (
        <p className="text-sm text-muted-foreground" data-testid="trust-blocked">
          {trustBlock}
        </p>
      ) : null}
      {message ? (
        <p className="rounded-xl bg-muted/60 px-3.5 py-2.5 text-sm" data-testid="install-message">
          {message}
        </p>
      ) : null}
      {sectorError ? (
        <p className="text-sm text-destructive" role="alert">
          {getApiErrorDetail(sectorError) ?? sectorError.message}
        </p>
      ) : null}
    </header>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return <span className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground ring-1 ring-inset ring-border">{children}</span>;
}

/** A titled block on the "What it can do" and "Releases" tabs. */
function Block({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-border/50 pb-6 last:border-0">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint ? <p className="text-xs text-muted-foreground text-pretty">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

const None = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;
const Mono = ({ items }: { items: string[] }) => (
  <ul className="flex flex-col gap-1 font-mono text-xs">
    {items.map((i) => (
      <li key={i} className="break-all">
        {i}
      </li>
    ))}
  </ul>
);

function CanDo({ release }: { release: PublicRelease }) {
  const view = describeInstall(release);
  const [toolQuery, setToolQuery] = React.useState("");
  const tools = (release.tools ?? []).filter((t) => !toolQuery || `${t.name} ${t.description ?? ""}`.toLowerCase().includes(toolQuery.toLowerCase()));
  return (
    <div className="flex flex-col gap-6">
      <Voice />
      <Block title="With your account">
        <p className="text-sm text-pretty">{view.account}</p>
      </Block>
      <Block title="Capabilities" hint="One line per capability it declares.">
        {view.things.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {view.things.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : (
          <None>It declares no capabilities.</None>
        )}
      </Block>
      {release.publishes?.length ? (
        <Block title="Rooms it publishes">
          <Mono items={release.publishes} />
        </Block>
      ) : null}
      {release.tools?.length ? (
        <Block title={`Tools · ${release.tools.length}`} hint="Each tool a strategy or agent can call, as <thread>.<tool>.">
          {release.tools.length > 12 ? (
            <input
              value={toolQuery}
              onChange={(e) => setToolQuery(e.target.value)}
              placeholder="Filter tools"
              aria-label="Filter tools"
              className="h-8 w-full max-w-xs rounded-lg bg-muted/60 px-2.5 text-[13px] outline-none ring-1 ring-transparent ring-inset focus:ring-ring/60"
            />
          ) : null}
          <ul className="grid max-h-[28rem] gap-x-6 gap-y-2 overflow-y-auto pr-1 sm:grid-cols-2 slick-scrollbar">
            {tools.map((t) => (
              <li key={t.name} className="min-w-0">
                <p className="font-mono text-xs font-medium">
                  {release.name}.{t.name}
                </p>
                {t.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{t.description}</p> : null}
              </li>
            ))}
          </ul>
        </Block>
      ) : null}
      <Block title="Rooms it listens to">{view.rooms.length ? <Mono items={view.rooms} /> : <None>None.</None>}</Block>
      <Block title="Addresses it says it talks to" hint="It says it talks to these addresses. It is not limited to them.">
        {view.hosts.length ? <Mono items={view.hosts} /> : <None>None: it reaches nothing of its own.</None>}
      </Block>
      {release.kind === "network" ? (
        <Block title="Who holds the keys">
          <p className="text-sm">{view.keys}</p>
        </Block>
      ) : null}
      <Block title="Permissions">{release.permissions.length ? <Mono items={release.permissions} /> : <None>None.</None>}</Block>
      {view.panels.length || release.ui?.length ? (
        <Block title="Panels it adds">
          <Mono items={[...(release.ui ?? []), ...view.panels]} />
        </Block>
      ) : null}
      {view.journalTypes.length ? (
        <Block title="Journal types it adds">
          <Mono items={view.journalTypes} />
        </Block>
      ) : null}
    </div>
  );
}

function Releases({ release, history }: { release: PublicRelease; history: PublicRelease[] }) {
  const view = describeInstall(release);
  return (
    <div className="flex flex-col gap-6">
      <Block title="Scan" hint={view.scan ? "What the scan flagged, and what it didn't check." : "Not scanned."}>
        {view.scan ? (
          <div className="flex flex-col gap-3 text-sm">
            {view.scan.flagged.length ? (
              <ul className="flex flex-col gap-1 font-mono text-xs text-destructive">
                {view.scan.flagged.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">The scan flagged nothing.</p>
            )}
            {view.scan.notChecked.length ? (
              <div>
                <p className="text-xs font-medium text-muted-foreground">Not checked</p>
                <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
                  {view.scan.notChecked.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {release.scan?.skipped?.length ? (
              <p className="text-xs text-muted-foreground">
                Shown, never run, so not scanned: <span className="font-mono">{release.scan.skipped.join(", ")}</span>
              </p>
            ) : null}
          </div>
        ) : null}
      </Block>
      {view.waiting.length ? (
        <Block title="Waiting on">
          <ul className="flex flex-col gap-1 text-sm">
            {view.waiting.map((w) => (
              <li key={w.orb_id}>
                Orb {w.orb_id}: {w.message}
              </li>
            ))}
          </ul>
        </Block>
      ) : null}
      <Block title="Every release" hint="Each is pinned by its content hash: code, manifest, README and icon together.">
        <ul className="flex flex-col" data-testid="release-history">
          {[...history].reverse().map((r) => (
            <li key={r.hash}>
              <Link
                to="/observatory/threads/$id"
                params={{ id: r.hash }}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-2 py-2 text-sm transition-colors hover:bg-accent/60",
                  r.hash === release.hash && "bg-accent/60",
                )}
              >
                <span className="w-16 font-medium tabular-nums">v{r.version}</span>
                <span className="w-20 text-xs text-muted-foreground">{r.state}</span>
                <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{r.hash}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Block>
    </div>
  );
}

function Information({ release }: { release: PublicRelease }) {
  const sectorId = useSectorStore((s) => s.activeSectorId);
  const row = (useSectorThreads(sectorId).data ?? []).find((r) => r.name === release.name);
  const usedBy = row ? [...row.used_by.orbs.map((id) => `orb #${id}`), ...row.used_by.deployments.map((id) => `deployment #${id}`)] : [];
  const items: [string, React.ReactNode][] = [
    ["Identifier", <span className="font-mono">{release.name}</span>],
    ["Version", release.version],
    ["Release", <span className="font-mono" title={release.hash}>{shortHash(release.hash)}</span>],
    ["State", release.trusted_by ? `${release.state} · trusted by ${release.trusted_by}` : release.state],
    ["Author", release.author ?? "—"],
    ["Type", release.kind === "network" ? "Network thread" : "Data thread"],
    ...(release.categories?.length ? [["Category", release.categories.map((c) => CATEGORY_LABELS[c] ?? c).join(", ")] as [string, React.ReactNode]] : []),
    ["License", release.license ?? "—"],
    [
      "Repository",
      release.repository ? (
        <a href={release.repository} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-primary hover:underline">
          Source <ExternalLink className="size-3" />
        </a>
      ) : (
        "—"
      ),
    ],
    ["This sector", row ? (row.installed ? "Installed" : "Not installed") : "—"],
    ["Used by", usedBy.length ? usedBy.join(", ") : "Nothing yet"],
  ];
  return (
    <aside className="flex flex-col gap-3 lg:sticky lg:top-6 lg:self-start" aria-label="Information">
      <h2 className="text-sm font-semibold">Information</h2>
      <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[13px]">
        {items.map(([k, v]) => (
          <React.Fragment key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </React.Fragment>
        ))}
      </dl>
    </aside>
  );
}

function DataThreadCredentials({ release }: { release: PublicRelease }) {
  const sectorId = useSectorStore((s) => s.activeSectorId);
  const rows = useSectorThreads(sectorId).data ?? [];
  const row = rows.find((r) => r.name === release.name);
  const install = useInstallSectorThread(sectorId);
  const instanceId = row?.instance_id ?? null;
  const isInstalledInSector = sectorId !== null && Boolean(row?.installed) && instanceId !== null;
  // Always edit the instance's current installed release (never a historical release being viewed).
  const activeRelease = row?.release ?? release;

  const secretsQuery = useInstanceSecrets(instanceId, isInstalledInSector);
  const putSecret = usePutInstanceSecret();
  const deleteSecret = useDeleteInstanceSecret();

  const declaredFields = getDataThreadCredentialFields(activeRelease);
  const storedSecrets = secretsQuery.data?.secrets ?? [];

  const [declaredValues, setDeclaredValues] = React.useState<Record<string, string>>({});
  const [customKey, setCustomKey] = React.useState("");
  const [customValue, setCustomValue] = React.useState("");

  React.useEffect(() => {
    setDeclaredValues({});
    setCustomKey("");
    setCustomValue("");
  }, [sectorId, release.name]);

  if (sectorId === null || !isInstalledInSector) {
    return (
      <div
        className="space-y-3 rounded-xl border border-border/60 bg-card/50 p-5"
        data-testid="data-thread-credentials-uninstalled"
      >
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <KeyRound className="size-4 text-muted-foreground" />
          Credentials are scoped per sector
        </div>
        <p className="text-sm text-muted-foreground">
          {sectorId === null
            ? "Select an active sector first to configure credentials for this data thread."
            : "Install this data thread in the active sector to store credentials for it."}
        </p>
        {sectorId !== null && row && !row.installed && release.state === "installed" ? (
          <Button
            size="sm"
            disabled={install.isPending}
            onClick={() =>
              install.mutate(release.name, {
                onError: (e) => toast.error(getApiErrorMessage(e, "Could not install thread.")),
              })
            }
          >
            Install in active sector
          </Button>
        ) : null}
      </div>
    );
  }

  const handleSaveDeclared = () => {
    const entries = declaredFields
      .map((f) => [f.name, declaredValues[f.name]?.trim() ?? ""] as const)
      .filter(([, v]) => v.length > 0);
    if (entries.length === 0 || instanceId === null) return;
    void Promise.all(
      entries.map(([name, value]) =>
        putSecret.mutateAsync({ instanceId, name, value }),
      ),
    )
      .then(() => {
        toast.success("Credentials saved");
        setDeclaredValues({});
      })
      .catch((e) => toast.error(getApiErrorMessage(e, "Could not save credentials.")));
  };

  const handleSaveCustom = () => {
    const name = customKey.trim();
    const value = customValue.trim();
    if (!name || !value || instanceId === null) return;
    void putSecret
      .mutateAsync({ instanceId, name, value })
      .then(() => {
        toast.success(`Saved ${name}`);
        setCustomKey("");
        setCustomValue("");
      })
      .catch((e) => toast.error(getApiErrorMessage(e, "Could not save credential.")));
  };

  const handleDelete = (name: string) => {
    if (instanceId === null) return;
    void deleteSecret
      .mutateAsync({ instanceId, name })
      .then(() => toast.success(`Removed ${name}`))
      .catch((e) => toast.error(getApiErrorMessage(e, `Could not remove ${name}.`)));
  };

  return (
    <div className="max-w-lg space-y-6" data-testid="data-thread-credentials">
      <InstanceConsumersPanel instanceId={instanceId} />
      {secretsQuery.isLoading ? (
        <div className="space-y-3" data-testid="thread-credentials-skeleton">
          <Skeleton className="h-3.5 w-32" />
          <div className="space-y-2 rounded-lg border border-border/60 p-3">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-9 w-full rounded-md" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-9 w-full rounded-md" />
          </div>
        </div>
      ) : secretsQuery.isError ? (
        <p className="text-sm text-destructive">
          {getApiErrorMessage(secretsQuery.error, "Could not load stored credentials.")}
        </p>
      ) : storedSecrets.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Stored credentials ({storedSecrets.length})
          </p>
          <ul className="divide-y divide-border/50 rounded-lg border border-border/60 bg-card/50">
            {storedSecrets.map((name) => (
              <li
                key={name}
                className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-mono text-foreground">{name}</p>
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${name}`}
                  disabled={deleteSecret.isPending}
                  onClick={() => handleDelete(name)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No credentials stored for this sector yet.</p>
      )}

      {declaredFields.length > 0 ? (
        <div className="space-y-3.5" data-testid="data-thread-secret-form">
          {declaredFields.map((field) => (
            <div key={field.name} className="space-y-1.5">
              <label
                className="text-xs font-medium text-foreground"
                htmlFor={`data-secret-${field.name}`}
              >
                {field.label}
              </label>
              <input
                id={`data-secret-${field.name}`}
                type="password"
                autoComplete="new-password"
                placeholder={field.placeholder ? undefined : field.label}
                value={declaredValues[field.name] ?? ""}
                onChange={(e) =>
                  setDeclaredValues((prev) => ({
                    ...prev,
                    [field.name]: e.target.value,
                  }))
                }
                className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none"
              />
              {field.placeholder ? (
                <p className="text-xs text-muted-foreground break-words whitespace-pre-wrap">
                  {field.placeholder}
                </p>
              ) : null}
            </div>
          ))}
          <div className="pt-1">
            <Button
              size="sm"
              disabled={
                putSecret.isPending ||
                !declaredFields.some((f) => Boolean(declaredValues[f.name]?.trim()))
              }
              className="active:scale-[0.96] transition-transform duration-150"
              onClick={handleSaveDeclared}
            >
              Save credentials
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3.5" data-testid="data-thread-custom-secret-form">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="data-secret-custom-key">
              Secret name
            </label>
            <input
              id="data-secret-custom-key"
              type="text"
              placeholder="e.g. api_key"
              value={customKey}
              onChange={(e) => setCustomKey(e.target.value)}
              className="h-10 w-full rounded-lg border border-input bg-card px-3 font-mono text-sm focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none"
            />
          </div>
          <div className="space-y-1.5">
            <label
              className="text-xs font-medium text-foreground"
              htmlFor="data-secret-custom-value"
            >
              Secret value
            </label>
            <input
              id="data-secret-custom-value"
              type="password"
              autoComplete="new-password"
              placeholder="Enter secret value"
              value={customValue}
              onChange={(e) => setCustomValue(e.target.value)}
              className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none"
            />
          </div>
          <div className="pt-1">
            <Button
              size="sm"
              disabled={putSecret.isPending || !customKey.trim() || !customValue.trim()}
              className="active:scale-[0.96] transition-transform duration-150"
              onClick={handleSaveCustom}
            >
              Save credential
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
