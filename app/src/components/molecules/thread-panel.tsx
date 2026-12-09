import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import api, { getApiErrorMessage } from "@/api/client";

export interface ThreadPanelPayload {
  title: string;
  slot: string;
  srcdoc: string;
  hash: string;
  help_url?: string;
  /** One of the thread's own tools the app calls once on open, to fill the panel (panels.mdx, "Init"). */
  init?: string;
}

export type PanelSlot = "main" | "orb" | "card" | "connect";

export interface ThreadPanelProps {
  hash: string | undefined;
  panel: PanelSlot;
  /** The instance the panel belongs to (an orb's or a data thread's). Without it, `init` and tool asks are off. */
  instanceId?: number;
  data?: Record<string, unknown>;
  onAsk?: (action: "connect") => void;
  /** Called once when the host serves no panel for `panel` (undeclared slot). */
  onMissing?: () => void;
  className?: string;
  /** Fill the parent top to bottom (a whole pane), with no frame of its own. */
  fill?: boolean;
}

/** The app tokens a panel gets as `--agx-<name>` (docs/reference/threads/panels.mdx, Theme). The bridge keeps only these. */
const PANEL_TOKENS = [
  "background", "foreground", "card", "card-foreground", "muted", "muted-foreground", "accent", "accent-foreground",
  "primary", "primary-foreground", "destructive", "border", "ring", "chart-1", "chart-2", "chart-3", "chart-4", "chart-5",
  "radius", "font-sans", "font-mono",
] as const;

export type PanelTheme = { mode: "light" | "dark"; preference: "light" | "dark" | "system"; tokens: Record<string, string> };

/** The theme as the app shows it now. On "system" the mode is what the system resolved to, so a panel never guesses. */
function readPanelTheme(preference: string | undefined, resolved: string | undefined): PanelTheme {
  const mode = resolved === "light" ? "light" : "dark";
  const css = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const name of PANEL_TOKENS) {
    const v = css.getPropertyValue(`--${name}`).trim();
    if (v) tokens[name] = v;
  }
  return { mode, preference: preference === "light" || preference === "dark" ? preference : "system", tokens };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A panel ask, read once: `connect`, `tool:<name>` or `download:<name>` (panels.mdx, "Asks"). Anything else is dropped. */
export function parseAsk(action: unknown): { kind: "connect" } | { kind: "tool" | "download"; tool: string } | null {
  if (action === "connect") return { kind: "connect" };
  if (typeof action !== "string") return null;
  const m = /^(tool|download):([a-zA-Z0-9_-]+)$/.exec(action);
  if (!m) return null;
  return { kind: m[1] === "tool" ? "tool" : "download", tool: m[2]! };
}

/** One of an instance's own tools (`POST /instances/:id/tools/:tool`): its output. */
export async function callInstanceTool(instanceId: number, tool: string, input: Record<string, unknown> = {}): Promise<unknown> {
  const { data } = await api.post<{ output?: unknown }>(`/instances/${instanceId}/tools/${encodeURIComponent(tool)}`, input);
  return data?.output;
}

/** A tool's output as a file, if it is `{ filename, content, mime? }`: saved by the app, never by the panel. */
export function downloadFromOutput(output: unknown): boolean {
  if (!isRecord(output) || typeof output.filename !== "string" || typeof output.content !== "string") return false;
  const filename = output.filename.replace(/[\\/\0]/g, "_").slice(0, 200) || "download";
  const mime = typeof output.mime === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(output.mime) ? output.mime : "text/plain";
  const url = URL.createObjectURL(new Blob([output.content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}

function safeHttpsUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

/**
 * Sandboxed Thread UI v1 panel renderer:
 * - `<iframe sandbox="allow-scripts" srcDoc={...} />` (opaque origin)
 * - Transfers one `MessagePort` on first load
 * - Immediately unmounts & marks panel unwell if a second `load` ever fires
 * - Gates `postMessage` on serialized bound data so unrelated re-renders (e.g. password keystrokes) never leak timing
 * - Reads `data-ask` through one grammar (`connect`, `tool:<name>`, `download:<name>`); the rest is dropped
 * - Renders `help_url` (`https:` only, no userinfo) outside the iframe as a host-owned link
 */
/** A thread's own surface content: its `main` panel, else `orb`, else `card`, else the quiet line. When the host
 *  declares the slots (`ui`), the choice is read directly; only with no declaration is a missing slot probed
 *  (remounting per slot so each probed slot fetches on its own). Orbs and data threads share it. */
const SURFACE_ORDER = ["main", "orb", "card"] as const;
type SurfaceSlot = (typeof SURFACE_ORDER)[number];

export function ThreadSurface({
  hash,
  data,
  ui,
  fill,
  instanceId,
  onAsk,
}: {
  hash: string;
  data?: Record<string, unknown>;
  ui?: string[];
  fill?: boolean;
  instanceId?: number;
  onAsk?: (action: "connect") => void;
}) {
  const [panel, setPanel] = React.useState<SurfaceSlot | "none">(() =>
    ui == null ? "main" : (SURFACE_ORDER.find((slot) => ui.includes(slot)) ?? "none"),
  );
  if (panel === "none") {
    return (
      <p className="p-4 text-xs text-muted-foreground" data-testid="thread-no-panel">
        This thread has no panel
      </p>
    );
  }
  const next = (): SurfaceSlot | "none" => {
    const later = SURFACE_ORDER.slice(SURFACE_ORDER.indexOf(panel) + 1);
    return (ui == null ? later[0] : later.find((slot) => ui.includes(slot))) ?? "none";
  };
  const inner = (
    <ThreadPanel
      key={panel}
      hash={hash}
      panel={panel}
      data={data}
      fill={fill}
      {...(instanceId !== undefined ? { instanceId } : {})}
      {...(onAsk ? { onAsk } : {})}
      onMissing={() => setPanel(next())}
    />
  );
  return fill ? inner : <div className="p-4">{inner}</div>;
}

export function ThreadPanel({ hash, panel, instanceId, data: given, onAsk, onMissing, className, fill }: ThreadPanelProps) {
  // What the panel shows: what the page passes, with each tool output merged over it.
  const [fromTools, setFromTools] = React.useState<Record<string, unknown>>({});
  const data = React.useMemo(() => (Object.keys(fromTools).length ? { ...given, ...fromTools } : given), [given, fromTools]);
  const busyRef = React.useRef(false);
  const instanceRef = React.useRef(instanceId);
  instanceRef.current = instanceId;
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const portRef = React.useRef<MessagePort | null>(null);
  const readyRef = React.useRef(false);
  const loadCountRef = React.useRef(0);
  const dataRef = React.useRef(data);
  const onAskRef = React.useRef(onAsk);
  const onMissingRef = React.useRef(onMissing);
  const [unwell, setUnwell] = React.useState(false);
  // Hidden until the panel has its theme, so it never flashes in the wrong one.
  const [themed, setThemed] = React.useState(false);
  const { theme: preference, resolvedTheme } = useTheme();
  const themeRef = React.useRef({ preference, resolvedTheme });
  themeRef.current = { preference, resolvedTheme };
  const sendTheme = React.useCallback(() => {
    const port = portRef.current;
    if (!port || !readyRef.current) return;
    // After the app's own class flip has painted, so the tokens read are the new theme's.
    requestAnimationFrame(() => {
      port.postMessage({ type: "theme", theme: readPanelTheme(themeRef.current.preference, themeRef.current.resolvedTheme) });
      setThemed(true);
    });
  }, []);

  dataRef.current = data;
  onAskRef.current = onAsk;
  onMissingRef.current = onMissing;

  const serializedData = JSON.stringify(data ?? null);

  const query = useQuery({
    queryKey: ["thread-ui", hash, panel],
    queryFn: async () => {
      const res = await api.get<ThreadPanelPayload>(`/threads/${hash}/ui/${panel}`);
      return res.data;
    },
    enabled: Boolean(hash),
    retry: false,
    staleTime: Infinity,
  });

  React.useEffect(() => {
    loadCountRef.current = 0;
    readyRef.current = false;
    setUnwell(false);
    setThemed(false);
    return () => {
      portRef.current?.close();
      portRef.current = null;
    };
  }, [hash, panel, query.data?.srcdoc]);

  React.useEffect(() => setFromTools({}), [hash, panel, instanceId]);

  const runTool = React.useCallback(async (kind: "tool" | "download" | "init", tool: string) => {
    const id = instanceRef.current;
    if (id === undefined || busyRef.current) return;
    busyRef.current = true;
    try {
      const output = await callInstanceTool(id, tool);
      if (kind === "download") {
        if (!downloadFromOutput(output)) toast.error(`${tool} gave nothing to download`);
      } else if (isRecord(output)) {
        setFromTools((prev) => ({ ...prev, ...output }));
      }
    } catch (e) {
      if (kind === "init") console.warn(`panel init ${tool} failed`, e);
      else toast.error(getApiErrorMessage(e, `${tool} failed`));
    } finally {
      busyRef.current = false;
    }
  }, []);

  const init = query.data?.init;
  React.useEffect(() => {
    if (init && instanceId !== undefined) void runTool("init", init);
  }, [init, instanceId, runTool]);

  React.useEffect(() => {
    if (readyRef.current && portRef.current && dataRef.current) {
      portRef.current.postMessage({ type: "data", data: dataRef.current });
    }
  }, [serializedData]);
  React.useEffect(() => {
    if (query.isError) onMissingRef.current?.();
  }, [query.isError]);
  React.useEffect(() => {
    sendTheme();
  }, [preference, resolvedTheme, sendTheme]);


  const handleLoad = React.useCallback(() => {
    loadCountRef.current += 1;
    if (loadCountRef.current > 1) {
      portRef.current?.close();
      portRef.current = null;
      setUnwell(true);
      return;
    }

    const win = iframeRef.current?.contentWindow;
    if (!win) return;

    const channel = new MessageChannel();
    portRef.current = channel.port1;
    channel.port1.onmessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; action?: string } | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ready") {
        readyRef.current = true;
        sendTheme();
        if (dataRef.current) channel.port1.postMessage({ type: "data", data: dataRef.current });
      } else if (msg.type === "ask") {
        // One place for every ask, orbs and data threads alike; anything not in the grammar is dropped.
        const ask = parseAsk(msg.action);
        if (!ask) return;
        if (ask.kind === "connect") onAskRef.current?.("connect");
        else void runTool(ask.kind, ask.tool);
      }
    };
    win.postMessage({ type: "init" }, "*", [channel.port2]);
  }, [sendTheme, runTool]);

  if (!hash || query.isError || !query.data) return null;

  if (unwell) {
    return (
      <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive" data-testid="thread-panel-unwell">
        Panel &ldquo;{query.data.title}&rdquo; navigated unexpectedly and was unmounted for safety.
      </div>
    );
  }

  const safeHelpUrl = safeHttpsUrl(query.data.help_url);

  return (
    <div className={className ?? (fill ? "flex h-full flex-col" : "space-y-2")} data-testid={`thread-panel-${panel}`}>
      <iframe
        ref={iframeRef}
        title={query.data.title}
        sandbox="allow-scripts"
        srcDoc={query.data.srcdoc}
        onLoad={handleLoad}
        style={{ opacity: themed ? 1 : 0, transition: "opacity 120ms ease-out" }}
        className={fill ? "w-full flex-1 border-0 bg-transparent" : "w-full min-h-[120px] rounded-md border bg-transparent"}
      />
      {safeHelpUrl ? (
        <p className="text-xs text-muted-foreground">
          Help:{" "}
          <a
            href={safeHelpUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4 hover:text-foreground"
            data-testid="thread-panel-help-url"
          >
            {safeHelpUrl}
          </a>
        </p>
      ) : null}
    </div>
  );
}
