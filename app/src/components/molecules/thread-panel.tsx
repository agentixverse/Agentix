import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import api from "@/api/client";

export interface ThreadPanelPayload {
  title: string;
  slot: string;
  srcdoc: string;
  hash: string;
  help_url?: string;
}

export interface ThreadPanelProps {
  hash: string | undefined;
  panel: "connect" | "card" | "orb";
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
 * - Enforces strict `data-ask` slot authorization (`connect` only in `slot === "connect"`)
 * - Renders `help_url` (`https:` only, no userinfo) outside the iframe as a host-owned link
 */
/** A thread's own surface content: its `orb` panel, else its `card`, else the
 *  quiet line. When the host declares the slots (`ui`), the choice is read
 *  directly; only with no declaration is a missing slot probed (remounting
 *  per slot so each probed slot fetches on its own). */
export function ThreadSurface({ hash, data, ui, fill }: { hash: string; data?: Record<string, unknown>; ui?: string[]; fill?: boolean }) {
  const [panel, setPanel] = React.useState<"orb" | "card" | "none">(() =>
    ui == null
      ? "orb" // host hasn't said yet: probe
      : ui.includes("orb")
        ? "orb"
        : ui.includes("card")
          ? "card"
          : "none",
  );
  if (panel === "none") {
    return (
      <p className="p-4 text-xs text-muted-foreground" data-testid="thread-no-panel">
        This thread has no panel
      </p>
    );
  }
  const inner = (
    <ThreadPanel
      key={panel}
      hash={hash}
      panel={panel}
      data={data}
      fill={fill}
      onMissing={() => setPanel(panel === "orb" ? "card" : "none")}
    />
  );
  return fill ? inner : <div className="p-4">{inner}</div>;
}

export function ThreadPanel({ hash, panel, data, onAsk, onMissing, className, fill }: ThreadPanelProps) {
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
        // Strict slot authorization: `connect` only in `slot === "connect"`; drop unknown actions.
        if (panel === "connect" && msg.action === "connect") {
          onAskRef.current?.("connect");
        }
      }
    };
    win.postMessage({ type: "init" }, "*", [channel.port2]);
  }, [panel, sendTheme]);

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
