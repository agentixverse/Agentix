/**
 * The strategy studio — now backed by the host.
 *
 * Structure is unchanged from R2 (files list + block document + validity
 * footer); what changed is where the data lives. Three consequences worth
 * naming, because they are why this file is simpler than its R2 version:
 *
 *  - **No local validity.** The footer renders the server's `Validity`,
 *    including its `missing[]` sentences. R2 computed the rule client-side and
 *    got it wrong (accepted a probe as an entry trigger); one implementation
 *    cannot disagree with itself.
 *  - **No optimistic tree surgery.** Every write returns the whole tree and
 *    the adapter puts it in the cache, so this component never patches nested
 *    arrays.
 *  - **The palette comes from the registry**, so this file contains no list of
 *    block types at all.
 */

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  Check,
  ChevronDown,
  FilePlus2,
  GripVertical,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";

import {
  useBlockRegistry,
  useStrategyMutations,
  useStrategyTree,
} from "@/api/adapters/strategy-studio";
import { useDeployment } from "@/api/adapters/strategy-compile";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/atoms/popover";
import { CompileApproval } from "@/components/organisms/compile-approval";
import { renderBlock } from "@/components/organisms/strategy-blocks";
import {
  emptyContentFor,
  paletteDisplay,
  sortPalette,
} from "@/constants/block-palette";
import type {
  BlockType,
  StrategyBlock,
  StrategyFile,
  StrategyValidity,
} from "@/types/strategy-studio";
import { cn } from "@/utils";

/* ─────────────────────────── the block palette ──────────────────────── */

function BlockPalette({
  onPick,
}: {
  onPick: (type: BlockType, content: Record<string, unknown>) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const registry = useBlockRegistry();
  const entries = sortPalette(registry.data ?? []);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" data-testid="add-block">
          <Plus className="size-4" /> Add block
          <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 p-2">
        {registry.isLoading && (
          <p className="text-muted-foreground p-2 text-xs">Loading palette…</p>
        )}
        {!registry.isLoading && entries.length === 0 && (
          <p className="text-muted-foreground p-2 text-xs">
            The block registry returned nothing.
          </p>
        )}
        <div className="flex flex-col gap-1">
          {entries.map((entry) => (
            <button
              key={entry.type}
              type="button"
              data-block-kind={entry.type}
              onClick={() => {
                onPick(entry.type, emptyContentFor(entry));
                setOpen(false);
              }}
              className="hover:bg-accent flex flex-col items-start gap-0.5 rounded-md p-2 text-left transition-colors"
            >
              <span className="flex w-full items-center gap-2">
                <span className="text-sm font-medium">{entry.label}</span>
                {entry.source !== "core" && (
                  <Badge variant="outline" className="text-[10px]">
                    {entry.source}
                  </Badge>
                )}
                {entry.judgment_only && (
                  <Badge variant="outline" className="text-[10px]">
                    judgment
                  </Badge>
                )}
              </span>
              <span className="text-muted-foreground text-xs">
                {paletteDisplay(entry.type).description}
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ───────────────────────────── one block ────────────────────────────── */

function toTransformStyle(
  transform: { x: number; y: number; scaleX: number; scaleY: number } | null,
  transition: string | undefined
): React.CSSProperties {
  if (!transform) return { transition };
  const { x, y, scaleX, scaleY } = transform;
  return {
    transform: `translate3d(${x}px, ${y}px, 0) scaleX(${scaleX}) scaleY(${scaleY})`,
    transition,
  };
}

function BlockCard({
  block,
  label,
  sectorId,
  strategyId,
  onEmit,
  onRemove,
  onPinVersion,
}: {
  block: StrategyBlock;
  label: string;
  sectorId: number | null;
  strategyId?: number;
  onEmit: (content: Record<string, unknown>) => void;
  onRemove: () => void;
  onPinVersion: (probeVersionId: number | null) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id });

  return (
    <div
      ref={setNodeRef}
      style={toTransformStyle(transform, transition)}
      data-block-id={block.id}
      data-block-type={block.type}
      className={cn(
        "group/block bg-card rounded-lg border p-4 shadow-xs transition-shadow",
        isDragging && "z-10 opacity-50"
      )}
    >
      <div className="mb-2 flex items-center gap-2">
        <button
          type="button"
          aria-label="Drag to reorder block"
          className="text-muted-foreground/50 hover:text-foreground cursor-grab active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
        <span className="text-xs font-medium tracking-wide uppercase">
          {label}
        </span>
        <button
          type="button"
          aria-label="Remove block"
          onClick={onRemove}
          className="text-muted-foreground/50 hover:text-destructive ml-auto opacity-0 transition-opacity group-hover/block:opacity-100 focus-visible:opacity-100"
        >
          <X className="size-4" />
        </button>
      </div>

      {renderBlock(block, onEmit, sectorId, onPinVersion, strategyId)}
    </div>
  );
}

/* ──────────────────────────── the document ──────────────────────────── */

function FileDocument({
  file,
  sectorId,
  strategyId,
  labelFor,
  onAddBlock,
  onRemoveBlock,
  onMoveBlock,
  onUpdateBlock,
  onPinVersion,
}: {
  file: StrategyFile;
  sectorId: number | null;
  strategyId?: number;
  labelFor: (type: BlockType) => string;
  onAddBlock: (type: BlockType, content: Record<string, unknown>) => void;
  onRemoveBlock: (blockId: number) => void;
  onMoveBlock: (blockId: number, position: number) => void;
  onUpdateBlock: (blockId: number, content: Record<string, unknown>) => void;
  onPinVersion: (blockId: number, probeVersionId: number | null) => void;
}) {
  const sensors = useSensors(
    // Blocks contain textareas; without an activation distance a click meant
    // to place a caret would start a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const target = file.blocks.find((block) => block.id === Number(over.id));
    if (!target) return;
    onMoveBlock(Number(active.id), target.position);
  }

  return (
    <div className="flex flex-col gap-3">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={file.blocks.map((block) => block.id)}
          strategy={verticalListSortingStrategy}
        >
          <div className="flex flex-col gap-3">
            {file.blocks.map((block) => (
              <BlockCard
                key={block.id}
                block={block}
                label={labelFor(block.type)}
                sectorId={sectorId}
                strategyId={strategyId}
                onEmit={(content) => onUpdateBlock(block.id, content)}
                onRemove={() => onRemoveBlock(block.id)}
                onPinVersion={(versionId) => onPinVersion(block.id, versionId)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      <div>
        <BlockPalette onPick={onAddBlock} />
      </div>
    </div>
  );
}

/* ─────────────────────────── the validity footer ────────────────────── */

export function ValidityFooter({ validity }: { validity: StrategyValidity }) {
  const unpinnedCount = validity.unpinned_probe_blocks?.length ?? 0;

  return (
    <div
      data-testid="validity-footer"
      data-can-compile={validity.deployable}
      className="bg-background/95 sticky bottom-0 flex flex-wrap items-center gap-4 border-t px-4 py-3 backdrop-blur lg:px-6"
    >
      <ValidityPip ok={validity.has_entry_trigger} label="Entry trigger" testId="entry" />
      <ValidityPip ok={validity.has_exit_trigger} label="Exit trigger" testId="exit" />

      {unpinnedCount > 0 && (
        <span
          className="text-muted-foreground flex items-center gap-1.5 text-xs"
          data-testid="unpinned-probe-note"
        >
          <span className="size-1.5 rounded-full bg-amber-500" />
          {unpinnedCount} scanner{unpinnedCount === 1 ? "" : "s"} unpinned (judged at compile)
        </span>
      )}

      <div className="ml-auto flex items-center gap-3">
        {/* The server's own sentences — not a client paraphrase that can drift
            out of step with the rule that produced them. */}
        {validity.missing.length > 0 && (
          <span className="text-muted-foreground text-xs" data-testid="validity-missing">
            {validity.missing.join(" · ")}
          </span>
        )}
      </div>
    </div>
  );
}

function ValidityPip({
  ok,
  label,
  testId,
}: {
  ok: boolean;
  label: string;
  testId: string;
}) {
  return (
    <span
      className="flex items-center gap-2 text-sm"
      data-validity={testId}
      data-ok={ok}
    >
      <span
        className={cn(
          "flex size-5 items-center justify-center rounded-full border",
          ok
            ? "border-green-500/40 bg-green-500/15 text-green-500"
            : "text-muted-foreground border-dashed"
        )}
      >
        {ok ? <Check className="size-3" /> : <X className="size-3" />}
      </span>
      <span className={cn(!ok && "text-muted-foreground")}>{label}</span>
    </span>
  );
}

/* ──────────────────────────── the studio ────────────────────────────── */

export function StrategyStudio({ strategyId }: { strategyId: number }) {
  const { tree, validity, isLoading } = useStrategyTree(strategyId);
  const mutations = useStrategyMutations(strategyId);
  const registry = useBlockRegistry();
  const deploymentQuery = useDeployment(strategyId);
  const deployment =
    deploymentQuery.status === "ready" ? deploymentQuery.data : null;

  const [activeFileId, setActiveFileId] = React.useState<number | null>(null);

  const labelFor = React.useCallback(
    (type: BlockType) =>
      registry.data?.find((entry) => entry.type === type)?.label ?? type,
    [registry.data]
  );

  const files = tree?.files ?? [];
  const activeFile =
    files.find((file) => file.id === activeFileId) ?? files[0] ?? null;

  const unpinnedCount = validity?.unpinned_probe_blocks?.length ?? 0;

  if (isLoading) {
    return <div className="text-muted-foreground p-8 text-sm">Loading strategy…</div>;
  }

  if (!tree || !validity) {
    return (
      <div className="text-muted-foreground p-8 text-sm">
        This strategy no longer exists.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 px-4 py-4 lg:px-6">
        <Input
          defaultValue={tree.name}
          onBlur={(event) => {
            if (event.target.value !== tree.name) {
              void mutations.renameStrategy(event.target.value);
            }
          }}
          aria-label="Strategy name"
          className="h-9 w-64 text-base font-semibold"
          data-testid="strategy-name"
        />
        <Badge variant="outline" className="text-xs">
          {tree.status}
        </Badge>
        {deployment?.status === "deployed" && deployment.dirty && (
          <Badge
            variant="outline"
            className="border-amber-500/40 bg-amber-500/10 text-amber-600 text-xs"
            data-testid="deployment-dirty-badge"
          >
            edited since deploy
          </Badge>
        )}
        {unpinnedCount > 0 && (
          <Badge
            variant="outline"
            className="border-dashed text-xs text-muted-foreground"
            data-testid="unpinned-scanners-badge"
          >
            {unpinnedCount} unpinned scanner{unpinnedCount === 1 ? "" : "s"}
          </Badge>
        )}
        <span className="text-muted-foreground text-xs">
          {files.length} file{files.length === 1 ? "" : "s"}
        </span>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
        <aside className="w-full shrink-0 px-4 lg:w-56 lg:px-0 lg:pl-6">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              Files
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Add file"
              data-testid="add-file"
              onClick={() => void mutations.addFile(`File ${files.length + 1}`)}
            >
              <FilePlus2 className="size-4" />
            </Button>
          </div>

          <ul className="flex flex-col gap-1" data-testid="file-list">
            {files.map((file, index) => (
              <li key={file.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setActiveFileId(file.id)}
                  data-file-id={file.id}
                  data-active={file.id === activeFile?.id}
                  className={cn(
                    "flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm transition-colors",
                    file.id === activeFile?.id
                      ? "bg-accent font-medium"
                      : "hover:bg-accent/50"
                  )}
                >
                  {file.name}
                </button>
                <button
                  type="button"
                  aria-label="Move file up"
                  disabled={index === 0}
                  onClick={() =>
                    void mutations.moveFile(file.id, files[index - 1].position)
                  }
                  className="text-muted-foreground/60 hover:text-foreground rotate-180 disabled:opacity-30"
                >
                  <ChevronDown className="size-3.5" />
                </button>
                {files.length > 1 && (
                  <button
                    type="button"
                    aria-label="Remove file"
                    onClick={() => void mutations.removeFile(file.id)}
                    className="text-muted-foreground/60 hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </aside>

        <main className="min-w-0 flex-1 px-4 pb-4 lg:px-6">
          {activeFile ? (
            <div className="flex flex-col gap-3">
              <Input
                key={activeFile.id}
                defaultValue={activeFile.name}
                onBlur={(event) => {
                  if (event.target.value !== activeFile.name) {
                    void mutations.renameFile(activeFile.id, event.target.value);
                  }
                }}
                aria-label="File name"
                className="h-8 w-64 text-sm"
                data-testid="file-name"
              />
              <FileDocument
                file={activeFile}
                sectorId={tree.sector_id}
                strategyId={strategyId}
                labelFor={labelFor}
                onAddBlock={(type, content) =>
                  void mutations.addBlock(activeFile.id, type, content)
                }
                onRemoveBlock={(blockId) => void mutations.removeBlock(blockId)}
                onMoveBlock={(blockId, position) =>
                  void mutations.moveBlock(blockId, position)
                }
                onUpdateBlock={(blockId, content) =>
                  void mutations.updateBlock(blockId, content)
                }
                onPinVersion={(blockId, versionId) =>
                  void mutations.pinProbeVersion(blockId, versionId)
                }
              />
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">
              No files yet — add one to start writing.
            </p>
          )}
        </main>
      </div>

      {/*
        Validity, then the compile flow: what the folder is missing, then what
        happens once it is missing nothing. Progressive disclosure per the
        brief — the bar is one line, the inspector is behind it.
      */}
      <ValidityFooter validity={validity} />
      <CompileApproval tree={tree} />
    </div>
  );
}
