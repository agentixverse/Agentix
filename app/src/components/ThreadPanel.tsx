import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";

/**
 * A thread's own screen (docs/reference/threads/panels.mdx), ported from agentix-full's thread-panel.
 * The thread writes it; the host checks it against an allow-list and serves it as a sandboxed srcdoc with one
 * bridge script. The app only hands it data and the theme over a single MessagePort:
 * - `<iframe sandbox="allow-scripts">`: an opaque origin, no forms, no navigation, no network (the CSP says so too)
 * - one port, transferred on the first load; a second load means it tried to navigate, so it is taken down
 * - it can't reach the app; the app sends it `data` (what the orb page already shows) and `theme`
 * Asks (panels.mdx "Asks"): `tool:<name>` calls the thread's own tool (on this orb's instance) and merges its output
 * into the panel's data; `download:<name>` calls it and saves `{ filename, content, mime? }` as a file; the slot's
 * `init` tool runs once when the panel opens. `connect` says plainly that connecting isn't available here yet.
 */

type Payload = { title: string; slot: string; srcdoc: string; hash: string; help_url?: string; init?: string };

/** The app's colours under the names panels read (`--agx-<name>`, panels.mdx "Theme"). */
const TOKEN_FROM: Record<string, string> = {
  background: "--agx-surface-solid",
  foreground: "--agx-ink",
  card: "--agx-surface-solid",
  "card-foreground": "--agx-ink",
  muted: "--agx-hairline",
  "muted-foreground": "--agx-ink-3",
  border: "--agx-hairline-strong",
  primary: "--agx-ink",
  destructive: "--agx-negative",
};

function readTheme() {
  const css = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const [name, from] of Object.entries(TOKEN_FROM)) {
    const v = css.getPropertyValue(from).trim();
    if (v) tokens[name] = v;
  }
  const font = getComputedStyle(document.body).fontFamily;
  if (font) tokens["font-sans"] = font;
  // the panel follows what the app shows, not the system: this app has one, light, look
  return { mode: "light", preference: "light", tokens };
}

export function ThreadPanel({ thread, slot, data, orbId }: { thread: string; slot: string; data: Record<string, unknown>; orbId?: string | number }) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unwell, setUnwell] = useState(false);
  const [ready, setReady] = useState(false);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const port = useRef<MessagePort | null>(null);
  const loads = useRef(0);
  // what the panel's own tools answered, merged over the app's data
  const [extra, setExtra] = useState<Record<string, unknown>>({});
  const [note, setNote] = useState<string | null>(null);
  const merged = { ...data, ...extra };
  const dataRef = useRef(merged);
  dataRef.current = merged;
  const serialized = JSON.stringify(merged);
  const orbRef = useRef(orbId);
  orbRef.current = orbId;

  useEffect(() => {
    let live = true;
    setPayload(null);
    setError(null);
    setUnwell(false);
    setReady(false);
    setExtra({});
    setNote(null);
    loads.current = 0;
    api
      .threadPanel(thread, slot)
      .then((p) => {
        if (!live) return;
        setPayload(p);
        if (p.init)
          api
            .threadTool(thread, p.init, {}, orbRef.current)
            .then((r) => {
              const out = r.output;
              if (live && isObject(out)) setExtra((x) => ({ ...x, ...out }));
            })
            .catch((e) => live && setNote(e instanceof Error ? e.message : "The panel's first data could not be loaded"));
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : "This thread's panel could not be loaded"));
    return () => {
      live = false;
      port.current?.close();
      port.current = null;
    };
  }, [thread, slot]);

  useEffect(() => {
    if (ready && port.current) port.current.postMessage({ type: "data", data: dataRef.current });
  }, [serialized, ready]);

  const onLoad = useCallback(() => {
    loads.current += 1;
    if (loads.current > 1) {
      port.current?.close();
      port.current = null;
      setUnwell(true);
      return;
    }
    const win = frame.current?.contentWindow;
    if (!win) return;
    const channel = new MessageChannel();
    port.current = channel.port1;
    channel.port1.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; action?: string } | null;
      if (msg?.type === "ask" && typeof msg.action === "string") {
        void askRef.current(msg.action);
        return;
      }
      if (msg?.type === "ready") {
        channel.port1.postMessage({ type: "theme", theme: readTheme() });
        channel.port1.postMessage({ type: "data", data: dataRef.current });
        setReady(true);
      }
    };
    win.postMessage({ type: "init" }, "*", [channel.port2]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ask = async (action: string) => {
    setNote(null);
    if (action === "connect") {
      setNote("Connecting an account from a panel isn't available in this app yet.");
      return;
    }
    const [kind, name] = action.split(":") as [string, string | undefined];
    if (!name || (kind !== "tool" && kind !== "download")) return;
    try {
      const { output } = await api.threadTool(thread, name, {}, orbRef.current);
      if (kind === "tool") {
        const out = output;
        if (isObject(out)) setExtra((x) => ({ ...x, ...out }));
        return;
      }
      const file = output as { filename?: unknown; content?: unknown; mime?: unknown };
      if (typeof file?.filename !== "string" || typeof file.content !== "string") throw new Error(`${name} didn't return a file`);
      const url = URL.createObjectURL(new Blob([file.content], { type: typeof file.mime === "string" ? file.mime : "text/plain" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename.replace(/[\\/]/g, "_");
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setNote(e instanceof Error ? e.message : `${name} failed`);
    }
  };

  const askRef = useRef(ask);
  askRef.current = ask;

  if (error) return <p className="text-[13px] text-[var(--agx-ink-3)]">{error}</p>;
  if (unwell) return <p className="text-[13px] text-[var(--agx-negative)]">This panel tried to leave its frame, so it was closed for safety.</p>;
  if (!payload) return null;
  return (
    <>
    {note && <p className="mb-2 text-[12px] text-[var(--agx-ink-3)]">{note}</p>}
    <iframe
      ref={frame}
      title={payload.title}
      sandbox="allow-scripts"
      srcDoc={payload.srcdoc}
      onLoad={onLoad}
      style={{ opacity: ready ? 1 : 0, transition: "opacity 120ms ease-out" }}
      className="h-full w-full flex-1 border-0 bg-transparent"
    />
    </>
  );
}

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
