/**
 * Block palette — DISPLAY METADATA ONLY.
 *
 * Demoted in R3 (ruled). `GET /api/strategy-blocks/registry` decides what
 * block types EXIST; this table only says how to describe the ones we happen
 * to recognize. A thread-shipped type therefore appears in the palette with no
 * client change — it simply renders with its server-provided label and a
 * generic description until someone writes better copy here.
 *
 * The lookup defaults gracefully rather than throwing or hiding: an unknown
 * type is still placeable. Hiding unrecognized types would quietly re-close
 * the palette that the whole architecture exists to keep open.
 */

import type { BlockType, PublishedBlockType } from "@/types/strategy-studio";

export interface BlockDisplay {
  /** One line, in the trader's language rather than the implementation's. */
  description: string;
  /** Sort weight; unknown types sort after everything described here. */
  order: number;
}

const DISPLAY: Record<string, BlockDisplay> = {
  context: {
    description:
      "Prose. The default block — describe how you trade, your preferences, your philosophy.",
    order: 1,
  },
  probe: {
    description:
      "A scanner. Describe the entry you look for; the agent writes the code and you can edit it.",
    order: 2,
  },
  condition: {
    description:
      "A gate checked at decision moments — when you may act. This is what makes a strategy have an entry trigger.",
    order: 3,
  },
  auto_exit: {
    description:
      "Exit conditions run continuously. Multiple allowed; if/else logic is fine.",
    order: 4,
  },
  threshold: {
    description:
      "A standing invariant you may never exceed. Enforced mechanically — the agent cannot talk past it.",
    order: 5,
  },
  pairs: {
    description: "The universe to trade, drawn from an orb's offerings.",
    order: 6,
  },
  checklist: {
    description:
      "Judgment items the agent must attest, with journal receipts, before acting.",
    order: 7,
  },
};

const FALLBACK: BlockDisplay = {
  description: "Contributed by an installed thread.",
  order: 99,
};

export function paletteDisplay(type: BlockType): BlockDisplay {
  return DISPLAY[type] ?? FALLBACK;
}

/** Registry order, with described types first and in their intended order. */
export function sortPalette(
  entries: PublishedBlockType[]
): PublishedBlockType[] {
  return [...entries].sort(
    (a, b) => paletteDisplay(a.type).order - paletteDisplay(b.type).order
  );
}

/**
 * A new block's starting content, derived from the registry descriptor rather
 * than from a hard-coded table.
 *
 * This is the piece that keeps the palette genuinely open: a thread-shipped
 * type with fields we have never seen still gets a valid empty `content`,
 * because the shape is read from `content_fields` at runtime. Required fields
 * are seeded with an empty value of the right kind; `enum` takes its first
 * option, since the server rejects a missing required enum (this is exactly
 * `threshold.on_violation`, which has no default by design).
 */
export function emptyContentFor(
  entry: PublishedBlockType
): Record<string, unknown> {
  const content: Record<string, unknown> = {};

  for (const [field, descriptor] of Object.entries(entry.content_fields ?? {})) {
    if (!descriptor.required) continue;

    switch (descriptor.kind) {
      case "string":
        content[field] = "";
        break;
      case "number":
        content[field] = 0;
        break;
      case "boolean":
        content[field] = false;
        break;
      case "enum":
        content[field] = descriptor.options?.[0] ?? "";
        break;
      case "array":
        content[field] = [];
        break;
      case "object":
        content[field] = {};
        break;
      default:
        // "unknown" — the registry degrades rather than throwing, and so do we.
        content[field] = null;
    }
  }

  return content;
}
