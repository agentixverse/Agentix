import { memo, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const REMARK_PLUGINS = [remarkGfm];

function isSafeHref(href: string | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:";
  } catch {
    return false;
  }
}

const MARKDOWN_COMPONENTS: Components = {
  a({ href, children, ...rest }: ComponentPropsWithoutRef<"a">) {
    if (!isSafeHref(href)) {
      return <span>{children}</span>;
    }
    const external = /^https?:\/\//i.test(href!.trim());
    return (
      <a
        href={href}
        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        {...rest}
      >
        {children}
      </a>
    );
  },
  table({ children, ...rest }: ComponentPropsWithoutRef<"table">) {
    return (
      <div className="agx-md-table-wrap">
        <table {...rest}>{children}</table>
      </div>
    );
  },
  input({ type, checked, ...rest }: ComponentPropsWithoutRef<"input">) {
    if (type === "checkbox") {
      return (
        <input
          type="checkbox"
          checked={Boolean(checked)}
          readOnly
          disabled
          aria-label={checked ? "Completed item" : "Incomplete item"}
          className="agx-md-checkbox"
        />
      );
    }
    return <input type={type} {...rest} />;
  },
};

export interface MarkdownMessageProps {
  content: string;
  compact?: boolean;
  streaming?: boolean;
  className?: string;
}

/**
 * Safe GFM Markdown renderer styled with Tailwind Typography (`@tailwindcss/typography`)
 * and tuned to Agentix's neutral surfaces, tabular numbers, and narrow sidebars/cards.
 */
export const MarkdownMessage = memo(function MarkdownMessage({
  content,
  compact = false,
  streaming = false,
  className = "",
}: MarkdownMessageProps) {
  return (
    <div
      className={`agx-md prose prose-sm max-w-none ${compact ? "agx-md-compact" : ""} ${streaming ? "agx-md-streaming" : ""} ${className}`.trim()}
    >
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
