import * as React from "react";
import { useQuery } from "@tanstack/react-query";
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
  panel: "connect" | "card";
  data?: Record<string, unknown>;
  onAsk?: (action: "connect") => void;
  className?: string;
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
export function ThreadPanel({ hash, panel, data, onAsk, className }: ThreadPanelProps) {
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const portRef = React.useRef<MessagePort | null>(null);
  const readyRef = React.useRef(false);
  const loadCountRef = React.useRef(0);
  const dataRef = React.useRef(data);
  const onAskRef = React.useRef(onAsk);
  const [unwell, setUnwell] = React.useState(false);

  dataRef.current = data;
  onAskRef.current = onAsk;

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
        if (dataRef.current) channel.port1.postMessage({ type: "data", data: dataRef.current });
      } else if (msg.type === "ask") {
        // Strict slot authorization: `connect` only in `slot === "connect"`; drop unknown actions.
        if (panel === "connect" && msg.action === "connect") {
          onAskRef.current?.("connect");
        }
      }
    };
    win.postMessage({ type: "init" }, "*", [channel.port2]);
  }, [panel]);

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
    <div className={className ?? "space-y-2"} data-testid={`thread-panel-${panel}`}>
      <iframe
        ref={iframeRef}
        title={query.data.title}
        sandbox="allow-scripts"
        srcDoc={query.data.srcdoc}
        onLoad={handleLoad}
        className="w-full min-h-[120px] rounded-md border bg-transparent"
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
