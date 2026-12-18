// Fiber (fnn) over JSON-RPC 2.0, and a mock with fault injection for the drills.
// Shapes follow nervosnetwork/fiber@1705ddcb crates/fiber-json-types/src/{info,invoice,payment}.rs:
// - node_info → NodeInfoResult { pubkey } (compressed secp256k1 hex, no 0x).
// - new_invoice(NewInvoiceParams { amount U128Hex, currency Fibb|Fibt|Fibd, description, payment_preimage,
//   expiry U64Hex seconds, hash_algorithm }) → InvoiceResult { invoice_address, invoice: CkbInvoice }, with the hash at
//   invoice.data.payment_hash.
// - get_invoice({ payment_hash }) → { invoice_address, invoice, status: Open|Cancelled|Expired|Received|Paid }.
// - parse_invoice({ invoice }) → { invoice: CkbInvoice { amount?: U128Hex, data: { payment_hash, attrs } } }, the payee
//   as attrs[{ payee_public_key }].
// - send_payment(SendPaymentCommandParams { invoice, max_fee_amount U128Hex, … }). It has no caller preimage: keysend
//   makes its own, so a keysend hash can't be stored before the send. The arena therefore only pays invoices.
// - get_payment({ payment_hash }) → { payment_hash, status: Created|Inflight|Success|Failed, failed_error?, fee, … }.

export type Hex = `0x${string}`;
export type InvoiceStatus = "Open" | "Cancelled" | "Expired" | "Received" | "Paid";
export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";
export type Payment = { payment_hash: Hex; status: PaymentStatus; failed_error?: string };

export type NewInvoice = { amount: bigint; description: string; expiry_s: number; payment_preimage: Hex };
/** What the arena sends: an invoice the payee made, and the most it will spend on routing fees. */
export type SendPayment = { invoice: string; max_fee_amount?: bigint };
export type ParsedInvoice = { payment_hash: Hex; amount: bigint | null; payee: string | null };

export interface FiberRpcClient {
  nodeInfo(): Promise<{ pubkey: string }>;
  newInvoice(p: NewInvoice): Promise<{ invoice_address: string; payment_hash: Hex }>;
  getInvoice(payment_hash: Hex): Promise<{ status: InvoiceStatus }>;
  parseInvoice(invoice: string): Promise<ParsedInvoice>;
  sendPayment(p: SendPayment): Promise<Payment>;
  /** Throws `PaymentNotFound` when the node has no payment with this hash. */
  getPayment(payment_hash: Hex): Promise<Payment>;
}

export class PaymentNotFound extends Error {}
export class RpcTimeout extends Error {}

const hex = (n: bigint | number): Hex => `0x${BigInt(n).toString(16)}`;
const big = (h: unknown): bigint | null => (typeof h === "string" && h.length > 0 ? BigInt(h) : null);

type CkbInvoice = { amount?: string; data: { payment_hash: Hex; attrs?: Record<string, unknown>[] } };
const payeeOf = (inv: CkbInvoice): string | null => {
  for (const a of inv.data.attrs ?? []) if (typeof a.payee_public_key === "string") return a.payee_public_key;
  return null;
};

/** A real fnn node. `currency` is the invoice network: `Fibb` mainnet, `Fibt` testnet, `Fibd` dev. */
export class JsonRpcFiberClient implements FiberRpcClient {
  private id = 0;
  constructor(private readonly url: string, private readonly opts: { currency?: string; token?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {}) {}

  private async call<T>(method: string, params: unknown): Promise<T> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
    let response: Response;
    try {
      response = await (this.opts.fetchImpl ?? fetch)(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params: [params] }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      });
    } catch (error) {
      // An abort or a dropped connection: the call may or may not have reached the node.
      throw new RpcTimeout(`${method}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const body = (await response.json()) as { result?: T; error?: { code: number; message: string } };
    if (body.error) {
      if (method === "get_payment" && /not found/i.test(body.error.message)) throw new PaymentNotFound(body.error.message);
      throw new Error(`${method}: ${body.error.message}`);
    }
    return body.result as T;
  }

  async nodeInfo() {
    const r = await this.call<{ pubkey: string }>("node_info", {});
    return { pubkey: r.pubkey };
  }
  async newInvoice(p: NewInvoice) {
    const r = await this.call<{ invoice_address: string; invoice: CkbInvoice }>("new_invoice", {
      amount: hex(p.amount),
      currency: this.opts.currency ?? "Fibt",
      description: p.description,
      expiry: hex(p.expiry_s),
      payment_preimage: p.payment_preimage,
      hash_algorithm: "sha256",
    });
    return { invoice_address: r.invoice_address, payment_hash: r.invoice.data.payment_hash };
  }
  async getInvoice(payment_hash: Hex) {
    const r = await this.call<{ status: InvoiceStatus }>("get_invoice", { payment_hash });
    return { status: r.status };
  }
  async parseInvoice(invoice: string) {
    const r = await this.call<{ invoice: CkbInvoice }>("parse_invoice", { invoice });
    return { payment_hash: r.invoice.data.payment_hash, amount: big(r.invoice.amount), payee: payeeOf(r.invoice) };
  }
  async sendPayment(p: SendPayment) {
    const r = await this.call<Payment>("send_payment", { invoice: p.invoice, ...(p.max_fee_amount !== undefined ? { max_fee_amount: hex(p.max_fee_amount) } : {}) });
    return { payment_hash: r.payment_hash, status: r.status, ...(r.failed_error ? { failed_error: r.failed_error } : {}) };
  }
  async getPayment(payment_hash: Hex) {
    const r = await this.call<Payment>("get_payment", { payment_hash });
    return { payment_hash: r.payment_hash, status: r.status, ...(r.failed_error ? { failed_error: r.failed_error } : {}) };
  }
}

/** sha256 of a 0x-hex preimage, as 0x-hex. */
export async function hashOf(preimage: Hex): Promise<Hex> {
  const bytes = Uint8Array.from(Buffer.from(preimage.slice(2), "hex"));
  return `0x${Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")}`;
}

export const newPreimage = (): Hex => `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;

type MockInvoice = { address: string; amount: bigint; status: InvoiceStatus; expires_at: number };

/**
 * A Fiber node in memory. Tests pay the arena's invoices (`payInvoice`), issue players' invoices
 * (`issuePlayerInvoice`), and read what each node received (`received`).
 * Faults: `timeoutNextSends` delivers then throws RpcTimeout (crash between send and reply); `dropNextSends` throws
 * before the node records anything; `offline` payees fail with no route; `settleLater` leaves sends Inflight until
 * `settleAll()`.
 */
export class MockFiberRpc implements FiberRpcClient {
  readonly invoices = new Map<Hex, MockInvoice>();
  readonly payments = new Map<Hex, Payment & { to: string; amount: bigint }>();
  readonly received = new Map<string, bigint>();
  readonly sendCalls: SendPayment[] = [];
  readonly offline = new Set<string>();
  readonly playerInvoices = new Map<string, { to: string; amount: bigint; payment_hash: Hex }>();
  timeoutNextSends = 0;
  dropNextSends = 0;
  settleLater = false;
  private n = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  async nodeInfo() {
    return { pubkey: "02arena" };
  }
  async newInvoice(p: NewInvoice) {
    const payment_hash = await hashOf(p.payment_preimage);
    const address = `fibt${++this.n}arena`;
    this.invoices.set(payment_hash, { address, amount: p.amount, status: "Open", expires_at: this.now() + p.expiry_s * 1000 });
    return { invoice_address: address, payment_hash };
  }
  async getInvoice(payment_hash: Hex) {
    const i = this.invoices.get(payment_hash);
    if (!i) throw new Error("invoice not found");
    if (i.status === "Open" && this.now() > i.expires_at) i.status = "Expired";
    return { status: i.status };
  }
  /** A player pays the arena's invoice. `force` pays even an expired one (a late payment the node still took). */
  payInvoice(payment_hash: Hex, force = false): void {
    const i = this.invoices.get(payment_hash);
    if (!i) throw new Error("no such invoice");
    if (!force && (i.status !== "Open" || this.now() > i.expires_at)) throw new Error("invoice not payable");
    i.status = "Paid";
  }
  /** A player's node makes an invoice for a claim, payable to `to`. */
  async issuePlayerInvoice(to: string, amount: bigint): Promise<string> {
    const address = `fibt${++this.n}${to}`;
    this.playerInvoices.set(address, { to, amount, payment_hash: await hashOf(newPreimage()) });
    return address;
  }
  async parseInvoice(invoice: string) {
    const i = this.playerInvoices.get(invoice);
    if (!i) throw new Error("invalid invoice");
    return { payment_hash: i.payment_hash, amount: i.amount, payee: i.to };
  }
  async sendPayment(p: SendPayment): Promise<Payment> {
    this.sendCalls.push(p);
    if (this.dropNextSends > 0) {
      this.dropNextSends -= 1;
      throw new RpcTimeout("send_payment: connection reset");
    }
    const target = this.playerInvoices.get(p.invoice);
    if (!target) throw new Error("invalid invoice");
    const existing = this.payments.get(target.payment_hash);
    if (existing && existing.status !== "Failed") return existing; // an invoice is paid once, as on a real node
    if (this.offline.has(target.to)) {
      const failed = { payment_hash: target.payment_hash, status: "Failed" as const, failed_error: "no path found", to: target.to, amount: target.amount };
      this.payments.set(target.payment_hash, failed);
      return failed;
    }
    const payment = { payment_hash: target.payment_hash, status: (this.settleLater ? "Inflight" : "Success") as PaymentStatus, to: target.to, amount: target.amount };
    this.payments.set(target.payment_hash, payment);
    if (!this.settleLater) this.credit(target.to, target.amount);
    if (this.timeoutNextSends > 0) {
      this.timeoutNextSends -= 1;
      throw new RpcTimeout("send_payment: timed out");
    }
    return payment;
  }
  settleAll(): void {
    for (const p of this.payments.values()) {
      if (p.status !== "Inflight") continue;
      p.status = "Success";
      this.credit(p.to, p.amount);
    }
  }
  async getPayment(payment_hash: Hex) {
    const p = this.payments.get(payment_hash);
    if (!p) throw new PaymentNotFound(`payment ${payment_hash} not found`);
    return { payment_hash: p.payment_hash, status: p.status, ...(p.failed_error ? { failed_error: p.failed_error } : {}) };
  }
  private credit(to: string, amount: bigint) {
    this.received.set(to, (this.received.get(to) ?? 0n) + amount);
  }
}
