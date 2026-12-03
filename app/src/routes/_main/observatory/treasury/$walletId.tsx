import { useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Eye,
  KeyRound,
  RefreshCw,
  Send,
  Shield,
} from "lucide-react";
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
import { PAGE_CARD, PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
import {
  type AllowlistEntry,
  decryptBrowserSealedPayload,
  generateBrowserSealKeypair,
  type SweepAllResult,
  type TreasuryOrbAccount,
  type TreasuryTransferResult,
  type TreasuryWalletDetail,
  useAddAllowlistEntry,
  useCheckWalletHealth,
  useExportWalletKey,
  useFundOrb,
  useRemoveAllowlistEntry,
  useSweepAllOrbs,
  useSweepOrb,
  useTreasuryAllowlist,
  useTreasuryWallet,
  useWithdrawTreasury,
  transferEnded,
} from "@/api/hooks/use-treasury";
import { custodyLabel, exportLabel } from "./index";
import { encodeQrMatrix } from "@/utils/qr";

export const Route = createFileRoute("/_main/observatory/treasury/$walletId")({
  component: TreasuryWalletDetailPage,
});

const QR_QUIET_ZONE = 4;

/** Real ISO/IEC 18004 QR Code SVG (Byte mode, ECC Level M, 4-module quiet zone). */
export function AddressQrSvg({ address }: { address: string }) {
  const qr = encodeQrMatrix(address);
  const total = qr.size + QR_QUIET_ZONE * 2;
  let path = "";
  for (let y = 0; y < qr.size; y++) {
    const row = qr.modules[y]!;
    for (let x = 0; x < qr.size; x++) {
      if (row[x]) {
        path += `M${x + QR_QUIET_ZONE} ${y + QR_QUIET_ZONE}h1v1h-1z`;
      }
    }
  }
  return (
    <svg
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
      className="size-24 shrink-0 rounded-md border border-border bg-white text-black"
      aria-label={`Receive QR for ${address}`}
      data-qr-version={qr.version}
      data-qr-size={qr.size}
    >
      <rect width={total} height={total} fill="#ffffff" />
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export interface BackupAccountOption {
  accountId: string;
  label: string;
  address: string;
}

export function resolveBackupAccountOptions(wallet: TreasuryWalletDetail): BackupAccountOption[] {
  const options: BackupAccountOption[] = [];
  for (const addr of wallet.addresses) {
    if (addr.id) {
      options.push({
        accountId: addr.id,
        label: `Treasury (${addr.family.toUpperCase()})`,
        address: addr.address,
      });
    }
  }
  for (const orb of wallet.orbs) {
    options.push({
      accountId: orb.id,
      label: `${orb.orbName ?? `Orb #${orb.orbId}`}${orb.archived ? " (Archived)" : ""}`,
      address: orb.address,
    });
  }
  return options;
}

function BackupKeyDialog({
  wallet,
  open,
  onOpenChange,
}: {
  wallet: TreasuryWalletDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const exportMutation = useExportWalletKey(wallet.id);
  const accountOptions = resolveBackupAccountOptions(wallet);
  const [selectedAccountId, setSelectedAccountId] = useState(
    accountOptions[0]?.accountId ?? wallet.id,
  );
  const [passphrase, setPassphrase] = useState("");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [sealedBlob, setSealedBlob] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const activeAccountId =
    accountOptions.some((o) => o.accountId === selectedAccountId)
      ? selectedAccountId
      : (accountOptions[0]?.accountId ?? wallet.id);

  const handleBrowserSealedExport = async () => {
    setLocalError(null);
    setRevealedKey(null);
    try {
      const { publicKeySpkiBase64, privateKey } = await generateBrowserSealKeypair();
      const res = await exportMutation.mutateAsync({
        accountId: activeAccountId,
        browserPublicKeySpki: publicKeySpkiBase64,
      });
      setSealedBlob(res.sealedPayload);
      const plaintext = await decryptBrowserSealedPayload(res.sealedPayload, privateKey);
      setRevealedKey(plaintext);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to export key");
    }
  };

  const handlePassphraseExport = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    try {
      const res = await exportMutation.mutateAsync({
        accountId: activeAccountId,
        passphrase,
      });
      setSealedBlob(res.sealedPayload);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to export key");
    }
  };

  const downloadBlob = (content: string, filename: string) => {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setPassphrase("");
          setRevealedKey(null);
          setSealedBlob(null);
          setLocalError(null);
          exportMutation.reset();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Back up key</DialogTitle>
          <DialogDescription>
            {wallet.export === "browser-sealed"
              ? "Your browser generates an ephemeral 4096-bit RSA-OAEP keypair and decrypts the sealed key locally. The host never sees the plaintext key."
              : wallet.export === "passphrase"
                ? "Enter a passphrase to seal the exported key before downloading."
                : "This wallet engine does not support key export."}
          </DialogDescription>
        </DialogHeader>

        {accountOptions.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="backup-account-select" className="text-xs font-medium text-foreground">
              Account to back up
            </label>
            <select
              id="backup-account-select"
              value={activeAccountId}
              onChange={(e) => {
                setSelectedAccountId(e.target.value);
                setRevealedKey(null);
                setSealedBlob(null);
                setLocalError(null);
              }}
              className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              {accountOptions.map((opt) => (
                <option key={opt.accountId} value={opt.accountId}>
                  {opt.label} ({opt.address.slice(0, 10)}…{opt.address.slice(-6)})
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {wallet.export === "browser-sealed" ? (
          <div className="flex flex-col gap-3">
            {!revealedKey ? (
              <Button
                type="button"
                disabled={exportMutation.isPending}
                onClick={() => void handleBrowserSealedExport()}
              >
                <Eye className="mr-1.5 size-4" />
                {exportMutation.isPending ? "Sealing & decrypting…" : "Reveal & download backup"}
              </Button>
            ) : (
              <div className="flex flex-col gap-2">
                <pre className="overflow-x-auto rounded-md border border-border bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap">
                  {revealedKey}
                </pre>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => downloadBlob(revealedKey, `${wallet.name}-backup.txt`)}
                >
                  <Download className="mr-1.5 size-4" />
                  Download backup
                </Button>
              </div>
            )}
          </div>
        ) : wallet.export === "passphrase" ? (
          <form onSubmit={(e) => void handlePassphraseExport(e)} className="flex flex-col gap-3">
            <Input
              type="password"
              required
              value={passphrase}
              placeholder="Encryption passphrase"
              onChange={(e) => setPassphrase(e.target.value)}
            />
            <Button type="submit" disabled={exportMutation.isPending || !passphrase}>
              {exportMutation.isPending ? "Sealing…" : "Generate sealed backup"}
            </Button>
            {sealedBlob ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => downloadBlob(sealedBlob, `${wallet.name}-sealed.json`)}
              >
                <Download className="mr-1.5 size-4" />
                Download sealed backup
              </Button>
            ) : null}
          </form>
        ) : null}

        {localError ? (
          <p className="text-xs text-destructive" role="alert">
            {localError}
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function isAllowlistEntryMature(entry: AllowlistEntry, now = Date.now()): boolean {
  const matureAt = entry.matureAt ?? entry.maturesAt ?? 0;
  return entry.mature && matureAt <= now;
}

export function formatAllowlistCoolingOff(entry: AllowlistEntry, now = Date.now()): string {
  if (isAllowlistEntryMature(entry, now)) {
    return "Ready";
  }
  const matureAt = entry.matureAt ?? entry.maturesAt ?? 0;
  const remainingMs = Math.max(0, matureAt - now);
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `Cooling off — ready in ${hours}h ${minutes}m`;
}

function formatGasReserveDisplay(raw: string, family: "eip155" | "solana"): string {
  const trimmed = raw.trim();
  if (/^\d{10,}$/.test(trimmed)) {
    const dec = family === "solana" ? 9 : 18;
    const val = BigInt(trimmed);
    const scale = 10n ** BigInt(dec);
    const whole = val / scale;
    const frac = (val % scale).toString().padStart(dec, "0").replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : `${whole}`;
  }
  return raw;
}

export function OrbRow({
  orb,
  onFund,
  onSweep,
}: {
  orb: TreasuryOrbAccount;
  onFund: (orb: TreasuryOrbAccount) => void;
  onSweep: (orb: TreasuryOrbAccount) => void;
}) {
  return (
    <div
      className={`${PAGE_CARD} flex flex-wrap items-center justify-between gap-3`}
      data-testid={`orb-row-${orb.orbId}`}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-outfit text-sm font-semibold text-foreground">
            {orb.orbName ?? `Orb #${orb.orbId}`}
          </span>
          {orb.sectorName ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {orb.sectorName}
            </span>
          ) : null}
          {orb.archived ? (
            <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-600 dark:text-amber-400">
              Archived
            </span>
          ) : null}
        </div>
        <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
          {orb.family} · {orb.address} · Gas reserve: {formatGasReserveDisplay(orb.gasReserve, orb.family)}
        </p>
      </div>

      <div className="flex items-center gap-2">
        {orb.balance ? (
          <span className="font-mono text-xs font-medium text-foreground">
            {orb.balance}
          </span>
        ) : null}
        {!orb.archived ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onFund(orb)}
          >
            Fund
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onSweep(orb)}
        >
          Sweep
        </Button>
      </div>
    </div>
  );
}

export function AllowedAddressesSection({
  entries,
  chains,
  now = Date.now(),
  onAdd,
  onRemove,
  isAdding,
  isRemoving,
  errorMessage,
}: {
  entries: AllowlistEntry[];
  chains: string[];
  now?: number;
  onAdd: (input: { chain: string; address: string; label: string }) => void;
  onRemove: (input: { chain: string; address: string }) => void;
  isAdding: boolean;
  isRemoving: boolean;
  errorMessage: string | null;
}) {
  const [chain, setChain] = useState(chains[0] ?? "eip155:177");
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedAddress = address.trim();
    const trimmedLabel = label.trim();
    if (!chain || !trimmedAddress) return;
    onAdd({ chain, address: trimmedAddress, label: trimmedLabel || trimmedAddress });
    setAddress("");
    setLabel("");
  };

  return (
    <section className="space-y-3" data-testid="allowed-addresses-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-outfit text-base font-semibold text-foreground">
            Allowed addresses ({entries.length})
          </h2>
          <p className="text-xs text-muted-foreground">
            New withdrawal addresses wait 24 hours before funds can be sent to them.
          </p>
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className={`${PAGE_CARD} grid gap-2 sm:grid-cols-[140px_1fr_1fr_auto]`}
      >
        {chains.length > 0 ? (
          <select
            name="allowlistChain"
            value={chain}
            onChange={(e) => setChain(e.target.value)}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            aria-label="Chain"
          >
            {chains.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        ) : (
          <Input
            name="allowlistChain"
            value={chain}
            placeholder="eip155:177"
            onChange={(e) => setChain(e.target.value)}
            required
          />
        )}
        <Input
          name="allowlistAddress"
          value={address}
          placeholder="0x... destination address"
          onChange={(e) => setAddress(e.target.value)}
          required
        />
        <Input
          name="allowlistLabel"
          value={label}
          placeholder="Label (e.g. Cold storage)"
          onChange={(e) => setLabel(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={isAdding || !address.trim()}>
          {isAdding ? "Adding…" : "Add address"}
        </Button>
      </form>

      {errorMessage ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      {entries.length === 0 ? (
        <div className={`${PAGE_CARD} py-6 text-center text-sm text-muted-foreground`}>
          No allowed withdrawal addresses yet. Add one above to start the 24-hour cooling-off period.
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {entries.map((entry) => {
            const mature = isAllowlistEntryMature(entry, now);
            const statusText = formatAllowlistCoolingOff(entry, now);
            return (
              <div
                key={`${entry.chain}-${entry.address}`}
                className={`${PAGE_CARD} flex flex-wrap items-center justify-between gap-3`}
                data-testid={`allowlist-entry-${entry.address}`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-outfit text-sm font-semibold text-foreground">
                      {entry.label}
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {entry.chain}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        mature
                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {statusText}
                    </span>
                  </div>
                  <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                    {entry.address}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isRemoving}
                  onClick={() => onRemove({ chain: entry.chain, address: entry.address })}
                  aria-label={`Remove ${entry.label}`}
                >
                  Remove
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function WithdrawForm({
  entries,
  chains,
  orbs,
  now = Date.now(),
  onSubmit,
  onCancel,
  isPending,
  errorMessage,
  result,
}: {
  entries: AllowlistEntry[];
  chains: string[];
  orbs: TreasuryOrbAccount[];
  now?: number;
  onSubmit: (input: {
    orbId?: string;
    toAddress: string;
    chain: string;
    asset: string;
    amount: string;
  }) => void;
  onCancel: () => void;
  isPending: boolean;
  errorMessage: string | null;
  result: TreasuryTransferResult | null;
}) {
  const matureEntries = entries.filter((e) => isAllowlistEntryMature(e, now));
  const [toAddress, setToAddress] = useState(matureEntries[0]?.address ?? "");
  const [chain, setChain] = useState(matureEntries[0]?.chain ?? chains[0] ?? "eip155:177");
  const [orbId, setOrbId] = useState("");
  const [asset, setAsset] = useState("HSK");
  const [amount, setAmount] = useState("");

  const selectedEntry = entries.find((e) => e.address === toAddress);
  const selectedIsMature = selectedEntry ? isAllowlistEntryMature(selectedEntry, now) : false;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!toAddress || !selectedIsMature || !chain || !asset.trim() || !amount.trim()) return;
    onSubmit({
      orbId: orbId || undefined,
      toAddress,
      chain,
      asset: asset.trim(),
      amount: amount.trim(),
    });
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="withdraw-destination" className="text-xs font-medium text-foreground">
          Destination address
        </label>
        <select
          id="withdraw-destination"
          name="toAddress"
          value={toAddress}
          onChange={(e) => {
            const addr = e.target.value;
            setToAddress(addr);
            const match = entries.find((entry) => entry.address === addr);
            if (match) setChain(match.chain);
          }}
          className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          required
        >
          <option value="" disabled>
            {matureEntries.length > 0
              ? "Select a mature allowed address"
              : "No mature allowed addresses available"}
          </option>
          {entries.map((entry) => {
            const mature = isAllowlistEntryMature(entry, now);
            const status = formatAllowlistCoolingOff(entry, now);
            return (
              <option
                key={`${entry.chain}-${entry.address}`}
                value={entry.address}
                disabled={!mature}
              >
                {entry.label} ({entry.address}) — {status}
              </option>
            );
          })}
        </select>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="withdraw-chain" className="text-xs font-medium text-foreground">
            Chain
          </label>
          <Input
            id="withdraw-chain"
            name="chain"
            value={chain}
            onChange={(e) => setChain(e.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="withdraw-source" className="text-xs font-medium text-foreground">
            Source (optional orb)
          </label>
          <select
            id="withdraw-source"
            name="orbId"
            value={orbId}
            onChange={(e) => setOrbId(e.target.value)}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          >
            <option value="">Treasury wallet</option>
            {orbs.map((orb) => (
              <option key={orb.id} value={orb.orbId}>
                {orb.orbName ?? `Orb #${orb.orbId}`}
                {orb.archived ? " (Archived)" : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="withdraw-asset" className="text-xs font-medium text-foreground">
            Asset
          </label>
          <Input
            id="withdraw-asset"
            name="asset"
            value={asset}
            placeholder="HSK or 0x..."
            onChange={(e) => setAsset(e.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="withdraw-amount" className="text-xs font-medium text-foreground">
            Amount
          </label>
          <Input
            id="withdraw-amount"
            name="amount"
            value={amount}
            placeholder="0.5"
            onChange={(e) => setAmount(e.target.value)}
            required
          />
        </div>
      </div>

      {errorMessage ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      {result ? (
        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          Withdrawal submitted. Transfer ID: <span className="font-mono">{result.transferId}</span>
          <br />
          Tx: <span className="font-mono break-all">{result.txHash}</span>
        </div>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Close
        </Button>
        <Button
          type="submit"
          disabled={isPending || !selectedIsMature || !amount.trim() || !asset.trim()}
        >
          {isPending ? "Withdrawing…" : "Withdraw"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function OrbTransferDialog({
  mode,
  wallet,
  orb,
  open,
  onOpenChange,
}: {
  mode: "fund" | "sweep";
  wallet: TreasuryWalletDetail;
  orb: TreasuryOrbAccount | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const fundMutation = useFundOrb(wallet.id);
  const sweepMutation = useSweepOrb(wallet.id);
  const mutation = mode === "fund" ? fundMutation : sweepMutation;

  const [chain, setChain] = useState(wallet.chains[0] ?? "eip155:177");
  const [asset, setAsset] = useState("HSK");
  const [amount, setAmount] = useState("");
  const [result, setResult] = useState<TreasuryTransferResult | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const attemptRef = useRef<{ key: string; id: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orb || !chain || !asset.trim() || !amount.trim()) return;
    setLocalError(null);
    setResult(null);
    const key = `${mode}:${orb.orbId}:${chain}:${asset.trim()}:${amount.trim()}`;
    if (!attemptRef.current || attemptRef.current.key !== key) {
      attemptRef.current = { key, id: crypto.randomUUID() };
    }
    try {
      const res = await mutation.mutateAsync({
        orbId: orb.orbId,
        chain,
        asset: asset.trim(),
        amount: amount.trim(),
        transferId: attemptRef.current.id,
      });
      attemptRef.current = null;
      setResult(res);
    } catch (err) {
      if (transferEnded(err)) attemptRef.current = null;
      setLocalError(err instanceof Error ? err.message : `Failed to ${mode} orb`);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          attemptRef.current = null;
          setAmount("");
          setResult(null);
          setLocalError(null);
          mutation.reset();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {mode === "fund" ? "Fund orb" : "Sweep orb"} — {orb?.orbName ?? (orb ? `Orb #${orb.orbId}` : "")}
          </DialogTitle>
          <DialogDescription>
            {mode === "fund"
              ? "Send funds from this treasury wallet to the orb."
              : "Sweep funds from this orb back to the treasury wallet."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${mode}-chain`} className="text-xs font-medium text-foreground">
              Chain
            </label>
            {wallet.chains.length > 0 ? (
              <select
                id={`${mode}-chain`}
                value={chain}
                onChange={(e) => setChain(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                {wallet.chains.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                id={`${mode}-chain`}
                value={chain}
                onChange={(e) => setChain(e.target.value)}
                required
              />
            )}
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${mode}-asset`} className="text-xs font-medium text-foreground">
                Asset
              </label>
              <Input
                id={`${mode}-asset`}
                value={asset}
                placeholder="HSK or 0x..."
                onChange={(e) => setAsset(e.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${mode}-amount`} className="text-xs font-medium text-foreground">
                Amount
              </label>
              <Input
                id={`${mode}-amount`}
                value={amount}
                placeholder="1.0"
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>
          </div>

          {localError ? (
            <p className="text-xs text-destructive" role="alert">
              {localError}
            </p>
          ) : null}

          {result ? (
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              {mode === "fund" ? "Funded" : "Swept"} successfully. Transfer ID:{" "}
              <span className="font-mono">{result.transferId}</span>
              <br />
              Tx: <span className="font-mono break-all">{result.txHash}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button type="submit" disabled={mutation.isPending || !amount.trim() || !asset.trim()}>
              {mutation.isPending
                ? mode === "fund"
                  ? "Funding…"
                  : "Sweeping…"
                : mode === "fund"
                  ? "Fund orb"
                  : "Sweep orb"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SweepAllDialog({
  wallet,
  entries,
  open,
  onOpenChange,
}: {
  wallet: TreasuryWalletDetail;
  entries: AllowlistEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const sweepAllMutation = useSweepAllOrbs(wallet.id);
  const now = Date.now();
  const matureEntries = entries.filter((e) => isAllowlistEntryMature(e, now));

  const [toAddress, setToAddress] = useState(matureEntries[0]?.address ?? "");
  const [chain, setChain] = useState(matureEntries[0]?.chain ?? wallet.chains[0] ?? "eip155:177");
  const [result, setResult] = useState<SweepAllResult | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const selectedEntry = entries.find((e) => e.address === toAddress);
  const selectedIsMature = selectedEntry ? isAllowlistEntryMature(selectedEntry, now) : false;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toAddress || !selectedIsMature || !chain) return;
    setLocalError(null);
    setResult(null);
    try {
      const res = await sweepAllMutation.mutateAsync({ toAddress, chain });
      setResult(res);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Failed to sweep all orbs");
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setResult(null);
          setLocalError(null);
          sweepAllMutation.reset();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Sweep everything to my address</DialogTitle>
          <DialogDescription>
            Sweeps every orb of this wallet (including archived orbs) to a mature allowlisted address.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="sweep-all-address" className="text-xs font-medium text-foreground">
              Destination address
            </label>
            <select
              id="sweep-all-address"
              value={toAddress}
              onChange={(e) => {
                const addr = e.target.value;
                setToAddress(addr);
                const match = entries.find((entry) => entry.address === addr);
                if (match) setChain(match.chain);
              }}
              className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              required
            >
              <option value="" disabled>
                {matureEntries.length > 0
                  ? "Select a mature allowed address"
                  : "No mature allowed addresses available"}
              </option>
              {entries.map((entry) => {
                const mature = isAllowlistEntryMature(entry, now);
                const status = formatAllowlistCoolingOff(entry, now);
                return (
                  <option
                    key={`${entry.chain}-${entry.address}`}
                    value={entry.address}
                    disabled={!mature}
                  >
                    {entry.label} ({entry.address}) — {status}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="sweep-all-chain" className="text-xs font-medium text-foreground">
              Chain
            </label>
            <Input
              id="sweep-all-chain"
              value={chain}
              onChange={(e) => setChain(e.target.value)}
              required
            />
          </div>

          {localError ? (
            <p className="text-xs text-destructive" role="alert">
              {localError}
            </p>
          ) : null}

          {result ? (
            <div className="rounded-md border border-border bg-muted/40 p-2.5 text-xs space-y-1">
              <p className="font-medium text-foreground">
                Swept {result.results.filter((r) => !r.error).length} / {result.results.length} orbs
              </p>
              {result.results.map((r) => (
                <p key={r.orbId} className="font-mono text-[11px] text-muted-foreground break-all">
                  Orb #{r.orbId}: {r.error ? `Error: ${r.error}` : r.txHash ?? "ok"}
                </p>
              ))}
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button
              type="submit"
              disabled={sweepAllMutation.isPending || !selectedIsMature}
            >
              {sweepAllMutation.isPending ? "Sweeping all…" : "Sweep everything"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WithdrawDialog({
  wallet,
  entries,
  open,
  onOpenChange,
}: {
  wallet: TreasuryWalletDetail;
  entries: AllowlistEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const withdrawMutation = useWithdrawTreasury(wallet.id);
  const [result, setResult] = useState<TreasuryTransferResult | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const attemptRef = useRef<{ key: string; id: string } | null>(null);

  const handleWithdraw = async (input: {
    orbId?: string;
    toAddress: string;
    chain: string;
    asset: string;
    amount: string;
  }) => {
    setLocalError(null);
    setResult(null);
    const key = `${input.orbId ?? "treasury"}:${input.toAddress}:${input.chain}:${input.asset}:${input.amount}`;
    if (!attemptRef.current || attemptRef.current.key !== key) {
      attemptRef.current = { key, id: crypto.randomUUID() };
    }
    try {
      const res = await withdrawMutation.mutateAsync({
        ...input,
        transferId: attemptRef.current.id,
      });
      attemptRef.current = null;
      setResult(res);
    } catch (err) {
      if (transferEnded(err)) attemptRef.current = null;
      setLocalError(err instanceof Error ? err.message : "Failed to withdraw");
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          attemptRef.current = null;
          setResult(null);
          setLocalError(null);
          withdrawMutation.reset();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Withdraw funds</DialogTitle>
          <DialogDescription>
            Send funds to a mature allowlisted address (24-hour cooling-off required).
          </DialogDescription>
        </DialogHeader>
        <WithdrawForm
          entries={entries}
          chains={wallet.chains}
          orbs={wallet.orbs}
          onSubmit={(input) => void handleWithdraw(input)}
          onCancel={() => onOpenChange(false)}
          isPending={withdrawMutation.isPending}
          errorMessage={localError}
          result={result}
        />
      </DialogContent>
    </Dialog>
  );
}

function TreasuryWalletDetailPage() {
  const { walletId } = Route.useParams();
  const walletQuery = useTreasuryWallet(walletId);
  const allowlistQuery = useTreasuryAllowlist(walletId);
  const checkHealth = useCheckWalletHealth(walletId);
  const addAllowlist = useAddAllowlistEntry(walletId);
  const removeAllowlist = useRemoveAllowlistEntry(walletId);

  const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const [fundOrb, setFundOrb] = useState<TreasuryOrbAccount | null>(null);
  const [sweepOrb, setSweepOrb] = useState<TreasuryOrbAccount | null>(null);
  const [sweepAllOpen, setSweepAllOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [allowlistError, setAllowlistError] = useState<string | null>(null);

  const wallet = walletQuery.data;
  const allowlistEntries = allowlistQuery.data ?? [];

  const copyAddress = (address: string) => {
    void navigator.clipboard?.writeText(address);
    setCopiedAddress(address);
    setTimeout(() => setCopiedAddress(null), 1500);
  };

  const handleAddAllowlist = async (input: { chain: string; address: string; label: string }) => {
    setAllowlistError(null);
    try {
      await addAllowlist.mutateAsync(input);
    } catch (err) {
      setAllowlistError(err instanceof Error ? err.message : "Failed to add allowed address");
    }
  };

  const handleRemoveAllowlist = async (input: { chain: string; address: string }) => {
    setAllowlistError(null);
    try {
      await removeAllowlist.mutateAsync(input);
    } catch (err) {
      setAllowlistError(err instanceof Error ? err.message : "Failed to remove allowed address");
    }
  };

  if (walletQuery.isLoading) {
    return (
      <div className={PAGE_CONTAINER}>
        <p className="text-sm text-muted-foreground">Loading wallet…</p>
      </div>
    );
  }

  if (!wallet) {
    return (
      <div className={PAGE_CONTAINER}>
        <Link
          to="/observatory/treasury"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Back to Treasury
        </Link>
        <p className="text-sm text-destructive">Wallet not found.</p>
      </div>
    );
  }

  const activeOrbs = wallet.orbs.filter((o) => !o.archived);
  const archivedOrbs = wallet.orbs.filter((o) => o.archived);

  return (
    <div className={PAGE_CONTAINER} data-testid="treasury-wallet-detail">
      <Link
        to="/observatory/treasury"
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Back to Treasury
      </Link>

      <PageHeader
        title={wallet.name}
        subtitle={`${wallet.engine} · ${custodyLabel(wallet.custody)} · ${exportLabel(wallet.export)}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setWithdrawOpen(true)}
            >
              <Send className="mr-1.5 size-3.5" />
              Withdraw
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSweepAllOpen(true)}
            >
              <ArrowUpRight className="mr-1.5 size-3.5" />
              Sweep everything to my address
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={checkHealth.isPending}
              onClick={() => checkHealth.mutate()}
            >
              <RefreshCw className={`mr-1.5 size-3.5 ${checkHealth.isPending ? "animate-spin" : ""}`} />
              Check health
            </Button>
            {wallet.export !== "none" ? (
              <Button type="button" size="sm" onClick={() => setBackupOpen(true)}>
                <KeyRound className="mr-1.5 size-3.5" />
                Back up key
              </Button>
            ) : null}
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium ${
            wallet.health.ok
              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : "bg-destructive/10 text-destructive"
          }`}
        >
          <span className={`size-2 rounded-full ${wallet.health.ok ? "bg-emerald-500" : "bg-destructive"}`} />
          {wallet.health.detail}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-0.5 text-muted-foreground">
          <Shield className="size-3" />
          {custodyLabel(wallet.custody)}
        </span>
      </div>

      {/* Addresses per family */}
      <section className="space-y-3">
        <h2 className="font-outfit text-base font-semibold text-foreground">Receive addresses</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {wallet.addresses.map((addr) => (
            <div
              key={`${addr.family}-${addr.address}`}
              className={`${PAGE_CARD} flex items-center gap-4`}
            >
              <AddressQrSvg address={addr.address} />
              <div className="min-w-0 flex-1">
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] uppercase text-muted-foreground">
                  {addr.family}
                </span>
                <p className="mt-1.5 truncate font-mono text-xs text-foreground">{addr.address}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="mt-1.5 h-7 px-2 text-xs"
                  onClick={() => copyAddress(addr.address)}
                >
                  {copiedAddress === addr.address ? (
                    <>
                      <Check className="mr-1 size-3.5 text-emerald-500" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="mr-1 size-3.5" /> Copy address
                    </>
                  )}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Orbs funded from this wallet */}
      <section className="space-y-3">
        <h2 className="font-outfit text-base font-semibold text-foreground">
          Orbs funded from this wallet ({wallet.orbs.length})
        </h2>
        {wallet.orbs.length === 0 ? (
          <div className={`${PAGE_CARD} py-6 text-center text-sm text-muted-foreground`}>
            No orbs are funded from this wallet yet.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {[...activeOrbs, ...archivedOrbs].map((orb) => (
              <OrbRow
                key={orb.id}
                orb={orb}
                onFund={(o) => setFundOrb(o)}
                onSweep={(o) => setSweepOrb(o)}
              />
            ))}
          </div>
        )}
      </section>

      {/* Allowed withdrawal addresses with 24h cooling-off */}
      <AllowedAddressesSection
        entries={allowlistEntries}
        chains={wallet.chains}
        onAdd={(input) => void handleAddAllowlist(input)}
        onRemove={(input) => void handleRemoveAllowlist(input)}
        isAdding={addAllowlist.isPending}
        isRemoving={removeAllowlist.isPending}
        errorMessage={allowlistError}
      />

      <BackupKeyDialog wallet={wallet} open={backupOpen} onOpenChange={setBackupOpen} />
      <OrbTransferDialog
        mode="fund"
        wallet={wallet}
        orb={fundOrb}
        open={Boolean(fundOrb)}
        onOpenChange={(open) => {
          if (!open) setFundOrb(null);
        }}
      />
      <OrbTransferDialog
        mode="sweep"
        wallet={wallet}
        orb={sweepOrb}
        open={Boolean(sweepOrb)}
        onOpenChange={(open) => {
          if (!open) setSweepOrb(null);
        }}
      />
      <SweepAllDialog
        wallet={wallet}
        entries={allowlistEntries}
        open={sweepAllOpen}
        onOpenChange={setSweepAllOpen}
      />
      <WithdrawDialog
        wallet={wallet}
        entries={allowlistEntries}
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
      />
    </div>
  );
}
