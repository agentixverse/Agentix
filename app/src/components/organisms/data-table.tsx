import * as React from "react";
import {
  ColumnDef,
  ColumnFiltersState,
  flexRender,
  getCoreRowModel,
  getFacetedRowModel,
  getFacetedUniqueValues,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  SortingState,
  useReactTable,
  VisibilityState,
} from "@tanstack/react-table";
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconLayoutColumns,
} from "@tabler/icons-react";

import { Button } from "@/components/atoms/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/atoms/dropdown-menu";
import { Label } from "@/components/atoms/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/atoms/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { Badge } from "@/components/atoms/badge";
import { useTrades } from "@/api/hooks/use-trades";
import { StrategyAttribution } from "@/components/molecules/strategy-attribution";
import type { Trade } from "@/api/types";
import { cn } from "@/utils";

const getStatusBadgeVariant = (
  status: Trade['status']
) => {
  switch (status) {
    case "SUCCEEDED":
      return "bg-green-500/20 text-green-500 border-green-500";
    case "FAILED":
    case "REJECTED":
      return "bg-red-500/20 text-red-500 border-red-500";
    case "EXECUTING":
    case "ANALYZING":
      return "bg-yellow-500/20 text-yellow-500 border-yellow-500";
    default:
      return "outline";
  }
};

export const columns: ColumnDef<Trade>[] = [
  {
    accessorKey: "summary",
    header: "Summary",
  },
  /*
    ── THE "TRADE TYPE" COLUMN IS GONE, AND IT WAS SHOWING THE STATUS ───────
    It was keyed to `tradeType`, which `trade_actions` does not have — R6
    established that a buy/sell/swap distinction lives inside `trade_context`
    and is not selected. So the column had nothing to render, and someone
    filled the cell with `row.original.status`.

    The result on screen: the SAME value under two different headings, one of
    which named a concept the system does not track. "Trade Type: SUCCEEDED"
    reads as a kind of trade. That is not an empty column — it is a labelled
    wrong answer, which is the more expensive of the two.

    Deleted rather than re-pointed. It comes back if and when the wire selects
    a real trade type.
  */
  {
    /*
      WHICH strategy acted. `folder_name` reached the wire in R18-A and the
      trades table is where the question gets asked — a row that says what
      happened without saying what caused it sends you to the detail page to
      find out.

      `StrategyAttribution` is reused rather than re-implemented so the three
      states stay identical everywhere: attributed with a name, attributed
      without one (the folder is gone — worth seeing), and genuinely
      unattributed. `accessorKey` is the folder id so sorting groups by
      strategy rather than alphabetising a display string.
    */
    accessorKey: "strategy_folder_id",
    header: "Strategy",
    cell: ({ row }) => <StrategyAttribution trade={row.original} />,
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => (
      <Badge
        variant="outline"
        className={cn("capitalize", getStatusBadgeVariant(row.original.status))}
      >
        {row.original.status.replace(/_/g, " ")}
      </Badge>
    ),
  },
  {
    // `created_at` — the wire's name. The key was `createdAt`, so the CELL
    // rendered correctly (it reads `row.original.created_at`) while sorting
    // and filtering on this column addressed a field that does not exist.
    accessorKey: "created_at",
    header: "Date",
    cell: ({ row }) => new Date(row.original.created_at).toLocaleDateString(),
  },
];

interface DataTableProps {
  sectorId: number | null;
}

export function DataTable({ sectorId }: DataTableProps) {
  // `useTrades` takes `number | null` since R10 — the `!` was asserting
  // non-null on a value the component explicitly types as nullable.
  const tradesState = useTrades(sectorId);
  const tradesData = tradesState.status === "ready" ? tradesState.data : undefined;
  const [data, setData] = React.useState<Trade[]>([]);
  const [columnVisibility, setColumnVisibility] =
    React.useState<VisibilityState>({});
  const [columnFilters, setColumnFilters] =
    React.useState<ColumnFiltersState>([]);
  const [sorting, setSorting] = React.useState<SortingState>([]);
  const [pagination, setPagination] = React.useState({
    pageIndex: 0,
    pageSize: 5,
  });
  const [isMounted, setIsMounted] = React.useState(false);

  React.useLayoutEffect(() => {
    setIsMounted(true);
  }, []);

  React.useEffect(() => {
    if (tradesData) {
      setData(tradesData);
    }
  }, [tradesData]);

  const table = useReactTable({
    data,
    columns,
    state: {
      sorting,
      columnVisibility,
      columnFilters,
      pagination,
    },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
  });

  const handleTabChange = (value: string) => {
    if (!tradesData) return;
    
    /*
      ── BOTH TABS FILTERED ON STATUSES THAT DO NOT EXIST ─────────────────
      Live wanted PROPOSED and APPROVED; Concluded wanted COMPLETED and
      CANCELLED. `trade_actions.status` is
      ANALYZING | REJECTED | EXECUTING | SUCCEEDED | FAILED — so of the six
      names between them, exactly ONE (FAILED) could ever match.

      The consequence is the History-filter bug in a third component: every
      one of this sector's 32 SUCCEEDED trades was invisible under a tab
      labelled "Concluded", and the tab worked perfectly while doing it.

      Kept as explicit status lists. These tabs are about what the AGENT is
      doing — analysing, executing, concluded — which is `status`, and that is
      a different axis from `mission_state`, which is about whether a POSITION
      is open. A mission can hold money while its latest action reads
      SUCCEEDED. Filtering one by the other would look reasonable and answer
      the wrong question, so the two stay apart.

      (This comment referenced `is_active` until R25. That flag is gone —
      see `Trade.mission_state`.)
    */
    let filteredData = tradesData;
    if (value === "live") {
      filteredData = tradesData.filter((trade) =>
        ["ANALYZING", "EXECUTING"].includes(trade.status),
      );
    } else if (value === "concluded") {
      filteredData = tradesData.filter((trade) =>
        ["SUCCEEDED", "FAILED", "REJECTED", "NO ENTRY", "CANCELLED", "CLOSED"].includes(trade.status),
      );
    }
    setData(filteredData);
    table.setPageIndex(0);
  };

  if (!isMounted) return null;

  return (
    <Tabs
      defaultValue="all"
      onValueChange={handleTabChange}
      className="w-full flex-col justify-start gap-6"
    >
      <div className="flex items-center justify-between">
        <TabsList className="hidden @4xl/main:flex">
          <TabsTrigger value="all">All Trades</TabsTrigger>
          <TabsTrigger value="live">Live</TabsTrigger>
          <TabsTrigger value="concluded">Concluded</TabsTrigger>
        </TabsList>
        <div className="flex items-center gap-2 ml-auto">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <IconLayoutColumns />
                <span className="hidden lg:inline">Customize Columns</span>
                <span className="lg:hidden">Columns</span>
                <IconChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {table
                .getAllColumns()
                .filter(
                  (column) =>
                    typeof column.accessorFn !== "undefined" &&
                    column.getCanHide(),
                )
                .map((column) => {
                  return (
                    <DropdownMenuCheckboxItem
                      key={column.id}
                      className="capitalize"
                      checked={column.getIsVisible()}
                      onCheckedChange={(value) =>
                        column.toggleVisibility(!!value)
                      }
                    >
                      {column.id.replace(/_/g, " ")}
                    </DropdownMenuCheckboxItem>
                  );
                })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <TabsContent
        value="all"
        className="relative flex flex-col gap-4 overflow-auto"
      >
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader className="bg-muted sticky top-0 z-10">
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => {
                    return (
                      <TableHead key={header.id} colSpan={header.colSpan}>
                        {header.isPlaceholder
                          ? null
                          : flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                      </TableHead>
                    );
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows?.length ? (
                table.getRowModel().rows.map((row) => (
                  <TableRow
                    key={row.id}
                    data-state={row.getIsSelected() && "selected"}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={columns.length}
                    className="h-24 text-center"
                  >
                    No results.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        <div className="flex items-center justify-between">
          <div className="text-muted-foreground hidden flex-1 text-sm lg:flex">
            {table.getFilteredRowModel().rows.length} row(s) available.
          </div>
          <div className="flex w-full items-center gap-8 lg:w-fit">
            <div className="hidden items-center gap-2 lg:flex">
              <Label
                htmlFor="rows-per-page"
                className="text-sm font-medium"
              >
                Rows per page
              </Label>
              <Select
                value={`${table.getState().pagination.pageSize}`}
                onValueChange={(value) => {
                  table.setPageSize(Number(value));
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-20"
                  id="rows-per-page"
                >
                  <SelectValue
                    placeholder={table.getState().pagination.pageSize}
                  />
                </SelectTrigger>
                <SelectContent side="top">
                  {[5, 10, 20].map((pageSize) => (
                    <SelectItem key={pageSize} value={`${pageSize}`}>
                      {pageSize}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex w-fit items-center justify-center text-sm font-medium">
              Page {table.getState().pagination.pageIndex + 1} of{" "}
              {table.getPageCount()}
            </div>
            <div className="ml-auto flex items-center gap-2 lg:ml-0">
              <Button
                variant="outline"
                className="hidden h-8 w-8 p-0 lg:flex"
                onClick={() => table.setPageIndex(0)}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">Go to first page</span>
                <IconChevronsLeft />
              </Button>
              <Button
                variant="outline"
                className="size-8"
                size="icon"
                onClick={() => table.previousPage()}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">Go to previous page</span>
                <IconChevronLeft />
              </Button>
              <Button
                variant="outline"
                className="size-8"
                size="icon"
                onClick={() => table.nextPage()}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">Go to next page</span>
                <IconChevronRight />
              </Button>
              <Button
                variant="outline"
                className="hidden size-8 lg:flex"
                size="icon"
                onClick={() => table.setPageIndex(table.getPageCount() - 1)}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">Go to last page</span>
                <IconChevronsRight />
              </Button>
            </div>
          </div>
        </div>
      </TabsContent>
    </Tabs>
  );
}
