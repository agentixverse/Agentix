import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Globe, KeyRound, Plus, RefreshCw, Shield, Wallet, XCircle } from "lucide-react";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Input } from "@/components/atoms/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { PAGE_CARD, PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
import {
  type ChainEntry,
  type ConfigField,
  type EngineDescriptorJson,
  type TestWalletConnectionResult,
  type TreasuryWalletSummary,
  useCheckChainHealth,
  useCreateTreasuryWallet,
  useTestTreasuryWallet,
  useTreasuryChains,
  useTreasuryWallets,
  useUpdateTreasuryChain,
  useWalletEngines,
} from "@/api/hooks/use-treasury";

export const Route = createFileRoute("/_main/observatory/treasury/")({
  component: TreasuryPage,
});

export function custodyLabel(custody: TreasuryWalletSummary["custody"]): string {
  switch (custody) {
    case "local":
      return "Local";
    case "remote-tee":
      return "Remote TEE";
    case "remote-mpc":
      return "Remote MPC";
  }
}

export function exportLabel(mode: TreasuryWalletSummary["export"]): string {
  switch (mode) {
    case "browser-sealed":
      return "Browser-sealed export";
    case "passphrase":
      return "Passphrase export";
    case "none":
      return "No export";
  }
}

/**
 * Pure dynamic renderer for engine config fields.
 * Renders 100% from `fields: ConfigField[]` with zero hardcoded engine-specific keys,
 * so any engine (e.g. Openfort, Local, ZeroDev) works automatically.
 */
export function DynamicEngineConfigFields({
  fields,
  values,
  onChange,
}: {
  fields: ConfigField[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
}) {
  if (fields.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        This engine requires no additional configuration.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="dynamic-engine-fields">
      {fields.map((field) => {
        const val = values[field.key] ?? "";
        const fieldId = `engine-field-${field.key}`;
        return (
          <div key={field.key} className="flex flex-col gap-1.5">
            <label htmlFor={fieldId} className="text-sm font-medium text-foreground">
              {field.label}
              {field.required ? <span className="ml-1 text-destructive">*</span> : null}
            </label>

            {field.kind === "select" ? (
              <select
                id={fieldId}
                name={field.key}
                required={field.required}
                value={val}
                onChange={(e) => onChange(field.key, e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">{field.placeholder ?? `Select ${field.label}`}</option>
                {(field.options ?? []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            ) : field.kind === "secret" ? (
              <Input
                id={fieldId}
                name={field.key}
                type="password"
                autoComplete="off"
                required={field.required}
                value={val}
                placeholder={field.placeholder ?? "Enter secret"}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            ) : field.kind === "url" ? (
              <Input
                id={fieldId}
                name={field.key}
                type="url"
                required={field.required}
                value={val}
                placeholder={field.placeholder ?? "https://..."}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            ) : field.kind === "chains" ? (
              <Input
                id={fieldId}
                name={field.key}
                type="text"
                required={field.required}
                value={val}
                placeholder={field.placeholder ?? "eip155:177, eip155:133"}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            ) : (
              <Input
                id={fieldId}
                name={field.key}
                type="text"
                required={field.required}
                value={val}
                placeholder={field.placeholder ?? ""}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            )}

            {field.help ? (
              <p className="text-xs text-muted-foreground">{field.help}</p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function buildConfigPayload(
  fields: ConfigField[],
  values: Record<string, string>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = (values[field.key] ?? "").trim();
    if (!raw && !field.required) continue;
    if (field.kind === "chains") {
      out[field.key] = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      out[field.key] = raw;
    }
  }
  return out;
}

export function CreateWalletForm({
  engines,
  onTest,
  onSubmit,
  isTesting,
  isSaving,
  testResult,
  errorMessage,
  onCancel,
}: {
  engines: EngineDescriptorJson[];
  onTest: (engineId: string, config: Record<string, unknown>) => void;
  onSubmit: (name: string, engineId: string, config: Record<string, unknown>) => void;
  isTesting: boolean;
  isSaving: boolean;
  testResult: TestWalletConnectionResult | null;
  errorMessage: string | null;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [engineId, setEngineId] = useState(engines[0]?.id ?? "");
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});

  const selectedEngine = engines.find((e) => e.id === engineId) ?? engines[0];

  const handleEngineChange = (nextId: string) => {
    setEngineId(nextId);
    setFieldValues({});
  };

  const handleFieldChange = (key: string, value: string) => {
    setFieldValues((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEngine) return;
    onSubmit(
      name.trim(),
      selectedEngine.id,
      buildConfigPayload(selectedEngine.config, fieldValues)
    );
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4" data-testid="create-wallet-form">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="wallet-name" className="text-sm font-medium text-foreground">
          Wallet name <span className="text-destructive">*</span>
        </label>
        <Input
          id="wallet-name"
          required
          value={name}
          placeholder="e.g. Main Treasury"
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="wallet-engine" className="text-sm font-medium text-foreground">
          Engine
        </label>
        <select
          id="wallet-engine"
          value={selectedEngine?.id ?? ""}
          onChange={(e) => handleEngineChange(e.target.value)}
          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {engines.map((engine) => (
            <option key={engine.id} value={engine.id}>
              {engine.name} ({custodyLabel(engine.custody)})
            </option>
          ))}
        </select>
        {selectedEngine ? (
          <div className="flex flex-wrap gap-1.5 pt-1 text-xs text-muted-foreground">
            <span className="rounded-md bg-muted px-2 py-0.5">{custodyLabel(selectedEngine.custody)}</span>
            <span className="rounded-md bg-muted px-2 py-0.5">{exportLabel(selectedEngine.export)}</span>
            <span className="rounded-md bg-muted px-2 py-0.5">
              {selectedEngine.families.join(", ")}
            </span>
          </div>
        ) : null}
      </div>

      {selectedEngine ? (
        <DynamicEngineConfigFields
          fields={selectedEngine.config}
          values={fieldValues}
          onChange={handleFieldChange}
        />
      ) : null}

      {testResult ? (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            testResult.ok
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : "border-destructive/30 bg-destructive/10 text-destructive"
          }`}
          data-testid="test-connection-result"
        >
          {testResult.ok ? (
            <CheckCircle2 className="size-4 shrink-0" />
          ) : (
            <XCircle className="size-4 shrink-0" />
          )}
          <span>
            {testResult.detail} ({testResult.latencyMs}ms)
          </span>
        </div>
      ) : null}

      {errorMessage ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <DialogFooter className="gap-2 sm:justify-between">
        <Button
          type="button"
          variant="outline"
          disabled={!selectedEngine || isTesting}
          onClick={() => {
            if (!selectedEngine) return;
            onTest(selectedEngine.id, buildConfigPayload(selectedEngine.config, fieldValues));
          }}
        >
          {isTesting ? "Testing…" : "Test connection"}
        </Button>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={!selectedEngine || !name.trim() || isSaving}>
            {isSaving ? "Creating…" : "Create wallet"}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

function WalletCard({ wallet }: { wallet: TreasuryWalletSummary }) {
  return (
    <Link
      to="/observatory/treasury/$walletId"
      params={{ walletId: wallet.id }}
      className={`${PAGE_CARD} flex flex-col gap-4 transition-colors hover:border-primary/40`}
      data-testid={`wallet-card-${wallet.id}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`size-2 shrink-0 rounded-full ${
                wallet.health.ok ? "bg-emerald-500" : "bg-destructive"
              }`}
              title={wallet.health.detail}
            />
            <h3 className="truncate font-outfit text-base font-semibold tracking-tight text-foreground">
              {wallet.name}
            </h3>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{wallet.health.detail}</p>
        </div>
        <span className="shrink-0 rounded-md bg-secondary px-2 py-0.5 font-mono text-[11px] font-medium text-secondary-foreground">
          {wallet.engine}
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-muted-foreground">
          <Shield className="size-3" />
          {custodyLabel(wallet.custody)}
        </span>
        <span className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-muted-foreground">
          <KeyRound className="size-3" />
          {exportLabel(wallet.export)}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-xs">
        <div>
          <span className="block text-muted-foreground">Total across orbs</span>
          <span className="font-mono font-medium text-foreground">
            {wallet.totalUsd === null ? "—" : `$${wallet.totalUsd.toLocaleString()}`}
          </span>
        </div>
        <div>
          <span className="block text-muted-foreground">Orbs</span>
          <span className="font-mono font-medium text-foreground">{wallet.orbCount}</span>
        </div>
        <div>
          <span className="block text-muted-foreground">Chains</span>
          <span className="truncate font-mono font-medium text-foreground">
            {wallet.chains.length > 0 ? wallet.chains.join(", ") : "Any"}
          </span>
        </div>
      </div>
    </Link>
  );
}

function ChainRow({
  chain,
  onSaveNodes,
  onCheckHealth,
  isSaving,
  isChecking,
}: {
  chain: ChainEntry;
  onSaveNodes: (caip2: string, nodes: string[]) => void;
  onCheckHealth: (caip2: string) => void;
  isSaving: boolean;
  isChecking: boolean;
}) {
  const [nodesText, setNodesText] = useState(chain.nodes.join(", "));
  const dirty = nodesText.trim() !== chain.nodes.join(", ");

  return (
    <div className={`${PAGE_CARD} flex flex-col gap-3`} data-testid={`chain-row-${chain.caip2}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Globe className="size-4 text-muted-foreground" />
          <span className="font-outfit text-sm font-semibold text-foreground">{chain.name}</span>
          <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
            {chain.caip2}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
              chain.healthy && chain.supportsSimulateV1
                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                : "bg-destructive/10 text-destructive"
            }`}
          >
            {chain.healthy && chain.supportsSimulateV1 ? (
              <CheckCircle2 className="size-3.5" />
            ) : (
              <XCircle className="size-3.5" />
            )}
            {chain.supportsSimulateV1 ? "eth_simulateV1 ready" : "eth_simulateV1 unavailable"}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isChecking}
            onClick={() => onCheckHealth(chain.caip2)}
          >
            <RefreshCw className={`mr-1.5 size-3.5 ${isChecking ? "animate-spin" : ""}`} />
            Check node
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          value={nodesText}
          onChange={(e) => setNodesText(e.target.value)}
          placeholder="https://rpc.example.com"
          aria-label={`RPC nodes for ${chain.caip2}`}
          className="font-mono text-xs"
        />
        <Button
          type="button"
          size="sm"
          disabled={!dirty || isSaving}
          onClick={() => {
            const parsed = nodesText
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            onSaveNodes(chain.caip2, parsed);
          }}
        >
          {isSaving ? "Saving…" : "Save nodes"}
        </Button>
      </div>

      {chain.detail ? (
        <p className="text-xs text-muted-foreground">{chain.detail}</p>
      ) : null}
    </div>
  );
}

function TreasuryPage() {
  const [tab, setTab] = useState<"wallets" | "chains">("wallets");
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const walletsQuery = useTreasuryWallets();
  const enginesQuery = useWalletEngines();
  const chainsQuery = useTreasuryChains();

  const testWallet = useTestTreasuryWallet();
  const createWallet = useCreateTreasuryWallet();
  const updateChain = useUpdateTreasuryChain();
  const checkChain = useCheckChainHealth();

  const wallets = walletsQuery.data ?? [];
  const engines = enginesQuery.data ?? [];
  const chains = chainsQuery.data ?? [];

  return (
    <div className={PAGE_CONTAINER} data-testid="treasury-page">
      <PageHeader
        title="Treasury"
        subtitle="Wallets that hold your funds, fund your orbs, and keep your RPC nodes healthy."
        action={
          <Button type="button" onClick={() => setIsCreateOpen(true)}>
            <Plus className="mr-1.5 size-4" />
            Create wallet
          </Button>
        }
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as "wallets" | "chains")}>
        <TabsList className="w-fit">
          <TabsTrigger value="wallets">
            Wallets
            <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
              {wallets.length}
            </span>
          </TabsTrigger>
          <TabsTrigger value="chains">
            Chains
            <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
              {chains.length}
            </span>
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {tab === "wallets" ? (
        walletsQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading wallets…</p>
        ) : wallets.length === 0 ? (
          <section className={`${PAGE_CARD} flex flex-col items-center justify-center gap-3 py-12 text-center`}>
            <Wallet className="size-8 text-muted-foreground" />
            <div>
              <h2 className="font-outfit text-base font-semibold text-foreground">
                No treasury wallets yet
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Create a wallet to fund orbs on supported chains.
              </p>
            </div>
            <Button type="button" onClick={() => setIsCreateOpen(true)}>
              <Plus className="mr-1.5 size-4" />
              Create wallet
            </Button>
          </section>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {wallets.map((wallet) => (
              <WalletCard key={wallet.id} wallet={wallet} />
            ))}
          </div>
        )
      ) : chainsQuery.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading chains…</p>
      ) : chains.length === 0 ? (
        <section className={`${PAGE_CARD} py-8 text-center text-sm text-muted-foreground`}>
          No chains configured yet.
        </section>
      ) : (
        <div className="flex flex-col gap-3">
          {chains.map((chain) => (
            <ChainRow
              key={chain.caip2}
              chain={chain}
              isSaving={updateChain.isPending}
              isChecking={checkChain.isPending}
              onSaveNodes={(caip2, nodes) => updateChain.mutate({ caip2, nodes })}
              onCheckHealth={(caip2) => checkChain.mutate(caip2)}
            />
          ))}
        </div>
      )}

      <Dialog
        open={isCreateOpen}
        onOpenChange={(open) => {
          setIsCreateOpen(open);
          if (!open) {
            testWallet.reset();
            createWallet.reset();
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create treasury wallet</DialogTitle>
            <DialogDescription>
              Choose a wallet engine and configure its connection. Test before saving.
            </DialogDescription>
          </DialogHeader>
          {enginesQuery.isLoading ? (
            <p className="py-4 text-sm text-muted-foreground">Loading engines…</p>
          ) : (
            <CreateWalletForm
              engines={engines}
              isTesting={testWallet.isPending}
              isSaving={createWallet.isPending}
              testResult={testWallet.data ?? null}
              errorMessage={
                createWallet.error?.message ?? testWallet.error?.message ?? null
              }
              onTest={(engine, config) => testWallet.mutate({ engine, config })}
              onSubmit={(name, engine, config) => {
                createWallet.mutate(
                  { name, engine, config },
                  {
                    onSuccess: () => {
                      setIsCreateOpen(false);
                      testWallet.reset();
                    },
                  }
                );
              }}
              onCancel={() => setIsCreateOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
