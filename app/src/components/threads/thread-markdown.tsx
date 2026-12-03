import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "@/utils";

/**
 * A thread's README or CHANGELOG. react-markdown renders no raw HTML, so a README can't run a script. Images are
 * not loaded: a remote image would tell its owner who read the page (release.mdx, "README"), so an image shows
 * as its alt text. Links open outside the app.
 */
const components: Components = {
  h1: ({ children }) => <h1 className="mt-2 mb-4 font-outfit text-2xl font-semibold tracking-tight text-balance">{children}</h1>,
  h2: ({ children }) => (
    <h2 className="mt-8 mb-3 border-b border-border/60 pb-2 font-outfit text-lg font-semibold tracking-tight text-balance">{children}</h2>
  ),
  h3: ({ children }) => <h3 className="mt-6 mb-2 text-sm font-semibold">{children}</h3>,
  p: ({ children }) => <p className="my-3 text-[14px] leading-relaxed text-pretty text-foreground/90">{children}</p>,
  ul: ({ children }) => <ul className="my-3 list-disc space-y-1.5 pl-5 text-[14px] leading-relaxed marker:text-muted-foreground">{children}</ul>,
  ol: ({ children }) => <ol className="my-3 list-decimal space-y-1.5 pl-5 text-[14px] leading-relaxed marker:text-muted-foreground">{children}</ol>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener" className="font-medium text-primary underline-offset-4 hover:underline">
      {children}
    </a>
  ),
  code: ({ className, children }) =>
    className ? (
      <code className={cn("font-mono text-[12.5px]", className)}>{children}</code>
    ) : (
      <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[12.5px]">{children}</code>
    ),
  pre: ({ children }) => (
    <pre className="my-4 overflow-x-auto rounded-xl bg-muted/60 p-4 text-[12.5px] leading-relaxed ring-1 ring-inset ring-border">{children}</pre>
  ),
  table: ({ children }) => (
    <div className="my-4 overflow-x-auto rounded-xl ring-1 ring-inset ring-border [&_thead:not(:has(th:not(:empty)))]:hidden">
      <table className="w-full border-collapse text-[13px]">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-border/60 bg-muted/40 px-3 py-2 text-left font-medium">{children}</th>,
  td: ({ children }) => <td className="border-b border-border/40 px-3 py-2 align-top tabular-nums">{children}</td>,
  blockquote: ({ children }) => <blockquote className="my-4 border-l-2 border-border pl-4 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="my-8 border-border/60" />,
  img: ({ alt }) => (alt ? <span className="text-muted-foreground">[{alt}]</span> : null),
};

export function ThreadMarkdown({ source, className }: { source: string; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {source}
      </ReactMarkdown>
    </div>
  );
}
