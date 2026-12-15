/* Ported as it is from agentix-full host-old/src/threads/ui.ts: a thread's own panels (docs/reference/threads/panels.mdx),
   checked against an allow-list, re-serialized, and served as a sandboxed srcdoc with the one bridge script. */
import { createHash } from "node:crypto";
import * as parse5 from "parse5";
import * as csstree from "css-tree";
import { Refusal } from "@agentix/kernel";
import type { Files } from "@agentix/sandbox";

type UiManifest = { name: string; hosts?: string[]; ui?: Record<string, unknown>; tools?: Record<string, unknown> };

const TOOL_NAME = /^[a-zA-Z0-9_-]+$/;

const MAX_BYTES = 64 * 1024;
const MAX_DEPTH = 60;
const MAX_NODES = 4_000;

const ALLOWED_TAGS = new Set([
  "style",
  "div",
  "span",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "header",
  "footer",
  "article",
  "aside",
  "main",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "button",
  "label",
  "strong",
  "em",
  "small",
  "code",
  "pre",
  "hr",
  "br",
  "b",
  "i",
  "u",
  "s",
  "sub",
  "sup",
  "mark",
]);

const ALLOWED_ATTRS = new Set([
  "class",
  "type",
  "role",
  "aria-label",
  "aria-hidden",
  "data-bind",
  "data-state",
  "data-if",
  "data-ask",
]);

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FORBIDDEN_CSS_FUNCS = new Set([
  "url",
  "image-set",
  "-webkit-image-set",
  "attr",
  "element",
  "paint",
  "expression",
]);

export interface PanelSpec {
  html: string;
  title: string;
  help_url?: string;
  /** A tool of the thread's own (`manifest.tools`) the app calls once when the panel opens, to fill it. */
  init?: string;
}

export interface CheckedPanel {
  canonicalHtml: string;
  srcdoc: string;
}

/** `data-ask` names an action: a plain key such as `connect`, or `tool:<name>` / `download:<name>` (panels.mdx, "Asks"). */
function assertSafeAsk(raw: string) {
  const value = raw.trim();
  const colon = value.indexOf(":");
  if (colon < 0) return assertSafeKey("data-ask", value);
  const verb = value.slice(0, colon);
  const name = value.slice(colon + 1);
  if ((verb !== "tool" && verb !== "download") || !TOOL_NAME.test(name) || FORBIDDEN_KEYS.has(name)) {
    throw new Refusal(400, `panel attribute data-ask has invalid action "${raw}"`);
  }
}

function assertSafeKey(attr: string, raw: string) {
  const value = raw.trim();
  if (!value || !/^[a-zA-Z0-9_.-]+$/.test(value)) {
    throw new Refusal(400, `panel attribute ${attr} has invalid key "${raw}"`);
  }
  for (const part of value.split(".")) {
    if (FORBIDDEN_KEYS.has(part)) {
      throw new Refusal(400, `panel attribute ${attr} cannot reference prototype key "${part}"`);
    }
  }
}

const ALLOWED_PSEUDO_CLASSES = new Set(["hover", "focus", "first-child", "last-child"]);
const FORBIDDEN_CSS_PROPS = new Set([
  "content",
  "filter",
  "backdrop-filter",
  "mask",
  "mask-image",
  "animation",
  "direction",
  "unicode-bidi",
  "user-select",
]);

function checkCss(css: string): string {
  let ast: csstree.CssNode;
  try {
    ast = csstree.parse(css, {
      onParseError(err) {
        throw new Error(err.message);
      },
    });
  } catch (e) {
    throw new Refusal(400, `panel CSS parse error: ${(e as Error).message}`);
  }

  csstree.walk(ast, {
    enter(node: csstree.CssNode) {
      if (node.type === "Atrule") {
        throw new Refusal(400, `panel CSS forbids @${node.name}`);
      }
      if (node.type === "PseudoElementSelector") {
        throw new Refusal(400, `panel CSS forbids pseudo-element ::${node.name}`);
      }
      if (node.type === "PseudoClassSelector") {
        const name = node.name.toLowerCase();
        if (!ALLOWED_PSEUDO_CLASSES.has(name)) {
          throw new Refusal(400, `panel CSS forbids pseudo-class :${node.name}`);
        }
      }
      if (node.type === "Url") {
        throw new Refusal(400, "panel CSS forbids url(...)");
      }
      if (node.type === "Function") {
        const fn = node.name.toLowerCase();
        if (FORBIDDEN_CSS_FUNCS.has(fn)) {
          throw new Refusal(400, `panel CSS forbids ${fn}(...)`);
        }
      }
      if (node.type === "AttributeSelector") {
        const attrName = node.name?.name?.toLowerCase() ?? "";
        // data-state is the panel's own; data-theme is set by the bridge on <html> (panels.mdx, Theme) and can't be
        // written by panel HTML (it isn't an allowed attribute), so selecting on it is safe.
        if ((attrName !== "data-state" && attrName !== "data-theme") || node.matcher !== "=") {
          throw new Refusal(400, "panel CSS only allows exact [data-state=\"...\"] and [data-theme=\"...\"] attribute selectors");
        }
      }
      if (node.type === "Declaration") {
        const prop = node.property.toLowerCase();
        if (FORBIDDEN_CSS_PROPS.has(prop) || prop.startsWith("animation-")) {
          throw new Refusal(400, `panel CSS forbids property "${prop}"`);
        }
        if (prop === "position") {
          const val = csstree.generate(node.value).trim().toLowerCase();
          if (val === "fixed" || val === "sticky") {
            throw new Refusal(400, `panel CSS forbids position: ${val}`);
          }
        }
      }
    },
  });

  return csstree.generate(ast);
}

function walkHtml(
  node: parse5.DefaultTreeAdapterTypes.Node,
  depth: number,
  state: { nodes: number; styleCount: number },
) {
  if (depth > MAX_DEPTH) {
    throw new Refusal(400, `panel HTML exceeds max depth of ${MAX_DEPTH}`);
  }
  state.nodes += 1;
  if (state.nodes > MAX_NODES) {
    throw new Refusal(400, `panel HTML exceeds max node count of ${MAX_NODES}`);
  }

  if ("tagName" in node) {
    const el = node as parse5.DefaultTreeAdapterTypes.Element;
    const tag = el.tagName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      throw new Refusal(400, `panel HTML forbids tag <${tag}>`);
    }
    if (tag === "style") {
      state.styleCount += 1;
      if (state.styleCount > 1) {
        throw new Refusal(400, "panel HTML allows at most one <style> block");
      }
      const css = (el.childNodes ?? [])
        .map((c) => ("value" in c ? String((c as parse5.DefaultTreeAdapterTypes.TextNode).value) : ""))
        .join("");
      const canonicalCss = checkCss(css);
      el.childNodes = [{ nodeName: "#text", value: canonicalCss, parentNode: el } as parse5.DefaultTreeAdapterTypes.TextNode];
    }

    for (const attr of el.attrs ?? []) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || !ALLOWED_ATTRS.has(name)) {
        throw new Refusal(400, `panel HTML forbids attribute "${attr.name}"`);
      }
      if (name === "type" && (tag !== "button" || attr.value.toLowerCase() !== "button")) {
        throw new Refusal(400, `panel HTML forbids type="${attr.value}" on <${tag}>`);
      }
      if (name === "data-bind" || name === "data-state" || name === "data-if") {
        assertSafeKey(name, attr.value);
      }
      if (name === "data-ask") assertSafeAsk(attr.value);
    }
  }

  if ("childNodes" in node && Array.isArray(node.childNodes)) {
    for (const child of node.childNodes) {
      walkHtml(child, depth + 1, state);
    }
  }
}

/**
 * Strict allow-list HTML+CSS AST checker + canonical re-serializer + round-trip verification.
 * Refuses any disallowed tag, attribute, CSS construct, or parser-differential markup.
 */
export function checkPanelHtml(rawHtml: string): CheckedPanel {
  if (Buffer.byteLength(rawHtml, "utf8") > MAX_BYTES) {
    throw new Refusal(400, `panel HTML exceeds ${MAX_BYTES} bytes`);
  }

  const fragment = parse5.parseFragment(rawHtml);
  walkHtml(fragment, 0, { nodes: 0, styleCount: 0 });

  const canonicalHtml = parse5.serialize(fragment);
  const reparsed = parse5.parseFragment(canonicalHtml);
  walkHtml(reparsed, 0, { nodes: 0, styleCount: 0 });
  const roundTrip = parse5.serialize(reparsed);
  if (roundTrip !== canonicalHtml) {
    throw new Refusal(400, "panel HTML failed canonical round-trip check");
  }

  return {
    canonicalHtml,
    srcdoc: buildPanelSrcdoc(canonicalHtml),
  };
}

const BRIDGE_SCRIPT = `(function(){
"use strict";
var qsa=Document.prototype.querySelectorAll;
var closest=Element.prototype.closest;
var getAttr=Element.prototype.getAttribute;
var setAttr=Element.prototype.setAttribute;
var remAttr=Element.prototype.removeAttribute;
var setText=Object.getOwnPropertyDescriptor(Node.prototype,"textContent").set;
var hasOwn=Object.hasOwn;
var FORBID={"__proto__":1,"constructor":1,"prototype":1};
var stateKeys=new WeakMap();
var port=null;
function read(obj,path){
  if(!obj||typeof obj!=="object")return undefined;
  var parts=path.split(".");
  var cur=obj;
  for(var i=0;i<parts.length;i++){
    var k=parts[i];
    if(FORBID[k]||!cur||typeof cur!=="object"||!hasOwn(cur,k))return undefined;
    cur=cur[k];
  }
  return cur;
}
function apply(data){
  var binds=qsa.call(document,"[data-bind]");
  for(var i=0;i<binds.length;i++){
    var el=binds[i];
    var v=read(data,getAttr.call(el,"data-bind"));
    if(v!==undefined)setText.call(el,String(v));
  }
  var states=qsa.call(document,"[data-state]");
  for(var j=0;j<states.length;j++){
    var sel=states[j];
    var sk=stateKeys.get(sel);
    if(sk===undefined){sk=getAttr.call(sel,"data-state")||"";stateKeys.set(sel,sk);}
    var sv=read(data,sk);
    if(sv!==undefined)setAttr.call(sel,"data-state",String(sv));
  }
  var ifs=qsa.call(document,"[data-if]");
  for(var k=0;k<ifs.length;k++){
    var iel=ifs[k];
    var iv=read(data,getAttr.call(iel,"data-if"));
    if(iv)remAttr.call(iel,"hidden");else setAttr.call(iel,"hidden","");
  }
}
var TOKENS={"background":1,"foreground":1,"card":1,"card-foreground":1,"muted":1,"muted-foreground":1,"accent":1,"accent-foreground":1,"primary":1,"primary-foreground":1,"destructive":1,"border":1,"ring":1,"chart-1":1,"chart-2":1,"chart-3":1,"chart-4":1,"chart-5":1,"radius":1,"font-sans":1,"font-mono":1};
var root=document.documentElement;
var setProp=CSSStyleDeclaration.prototype.setProperty;
function theme(t){
  if(!t||typeof t!=="object")return;
  var mode=t.mode==="light"?"light":"dark";
  setAttr.call(root,"data-theme",mode);
  var pref=t.preference==="light"||t.preference==="dark"||t.preference==="system"?t.preference:mode;
  setAttr.call(root,"data-theme-preference",pref);
  setProp.call(root.style,"color-scheme",mode);
  var tk=t.tokens;
  if(!tk||typeof tk!=="object")return;
  for(var name in TOKENS){
    if(!hasOwn(tk,name))continue;
    var v=tk[name];
    if(typeof v!=="string"||v.length>200||/url\\(|image|expression|[;{}<>\\\\]/i.test(v))continue;
    setProp.call(root.style,"--agx-"+name,v);
  }
}
window.addEventListener("message",function(e){
  if(port||e.source!==window.parent||!e.ports||!e.ports[0])return;
  port=e.ports[0];
  port.onmessage=function(m){
    if(!m.data)return;
    if(m.data.type==="data")apply(m.data.data);
    else if(m.data.type==="theme")theme(m.data.theme);
  };
  port.postMessage({type:"ready"});
});
document.addEventListener("click",function(e){
  if(!e.isTrusted||!port||!(e.target instanceof Element))return;
  var btn=closest.call(e.target,"[data-ask]");
  if(!btn)return;
  var action=getAttr.call(btn,"data-ask");
  if(action)port.postMessage({type:"ask",action:action});
});
})();`;

const BRIDGE_HASH = createHash("sha256").update(BRIDGE_SCRIPT, "utf8").digest("base64");

export function buildPanelSrcdoc(canonicalHtml: string): string {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; script-src 'sha256-${BRIDGE_HASH}'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><script>${BRIDGE_SCRIPT}</script></head><body>${canonicalHtml}</body></html>`;
}

export function resolvePanelPath(relPath: string): string {
  if (
    !relPath ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.includes("\0") ||
    relPath.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    throw new Refusal(400, `invalid panel path "${relPath}"`);
  }
  return relPath;
}

export function parsePanelSpec(raw: unknown, slot: string, allowedHosts?: string[], toolNames?: readonly string[]): PanelSpec {
  if (!raw || typeof raw !== "object") {
    throw new Refusal(400, `ui.${slot} must be an object`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.html !== "string" || !obj.html.trim()) {
    throw new Refusal(400, `ui.${slot}.html must be a non-empty string`);
  }
  if (typeof obj.title !== "string" || !obj.title.trim()) {
    throw new Refusal(400, `ui.${slot}.title must be a non-empty string`);
  }
  const html = resolvePanelPath(obj.html);
  let help_url: string | undefined;
  if (obj.help_url !== undefined) {
    if (typeof obj.help_url !== "string") {
      throw new Refusal(400, `ui.${slot}.help_url must be a string`);
    }
    let parsed: URL;
    try {
      parsed = new URL(obj.help_url);
    } catch {
      throw new Refusal(400, `ui.${slot}.help_url is not a valid URL`);
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw new Refusal(400, `ui.${slot}.help_url must be a clean https:// URL without credentials`);
    }
    if (allowedHosts && allowedHosts.length > 0) {
      const allowedOrigins = new Set(
        allowedHosts.map((h) => {
          try {
            return new URL(h).origin;
          } catch {
            return h;
          }
        }),
      );
      if (!allowedOrigins.has(parsed.origin)) {
        throw new Refusal(400, `ui.${slot}.help_url origin "${parsed.origin}" is not in manifest.hosts`);
      }
    }
    help_url = parsed.href;
  }
  let init: string | undefined;
  if (obj.init !== undefined) {
    if (typeof obj.init !== "string" || !TOOL_NAME.test(obj.init)) {
      throw new Refusal(400, `ui.${slot}.init must be a tool name`);
    }
    if (toolNames && !toolNames.includes(obj.init)) {
      throw new Refusal(400, `ui.${slot}.init names ${obj.init}, which isn't one of the thread's own tools`);
    }
    init = obj.init;
  }
  return { html, title: obj.title.trim(), ...(help_url ? { help_url } : {}), ...(init ? { init } : {}) };
}

/** Validate all declared `manifest.ui` panels against the allow-list AST checker. */
export function checkReleaseUi(manifest: UiManifest, files: Files): void {
  const ui = manifest.ui;
  if (!ui || typeof ui !== "object") return;
  for (const [slot, raw] of Object.entries(ui)) {
    const spec = parsePanelSpec(raw, slot, manifest.hosts, Object.keys(manifest.tools ?? {}));
    const bytes = files[spec.html];
    if (!bytes) {
      throw new Refusal(400, `ui.${slot} references missing file "${spec.html}"`);
    }
    checkPanelHtml(new TextDecoder().decode(bytes));
  }
}

/** Build the served response for `GET /threads/:hash/ui/:panel`. */
export function serveReleasePanel(
  manifest: UiManifest,
  files: Files,
  hash: string,
  slot: string,
): { title: string; slot: string; srcdoc: string; hash: string; help_url?: string; init?: string } {
  const ui = manifest.ui as Record<string, unknown> | undefined;
  if (!ui || !Object.hasOwn(ui, slot)) {
    throw new Refusal(404, `thread ${manifest.name} has no ui.${slot} panel`);
  }
  const spec = parsePanelSpec(ui[slot], slot, manifest.hosts, Object.keys(manifest.tools ?? {}));
  const bytes = files[spec.html];
  if (!bytes) {
    throw new Refusal(404, `panel file "${spec.html}" is missing from release`);
  }
  const checked = checkPanelHtml(new TextDecoder().decode(bytes));
  return {
    title: spec.title,
    slot,
    srcdoc: checked.srcdoc,
    hash,
    ...(spec.help_url ? { help_url: spec.help_url } : {}),
    ...(spec.init ? { init: spec.init } : {}),
  };
}
