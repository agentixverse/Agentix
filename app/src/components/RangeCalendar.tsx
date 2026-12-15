import { DayPicker, type DateRange } from "react-day-picker";
import { ChevronLeft, ChevronRight } from "lucide-react";

export type { DateRange };

/**
 * A one-month range calendar in the app's own look (react-day-picker underneath).
 * Days that have something on them read dark; empty days stay light but can still close a range.
 */
export function RangeCalendar({
  selected,
  onSelect,
  marked,
  month,
  latest,
}: {
  selected: DateRange | undefined;
  onSelect: (r: DateRange | undefined) => void;
  /** days with activity */
  marked: Date[];
  /** the month to open on */
  month: Date;
  /** nothing after this day can be picked */
  latest: Date;
}) {
  return (
    <DayPicker
      mode="range"
      selected={selected}
      onSelect={onSelect}
      defaultMonth={month}
      showOutsideDays
      disabled={{ after: latest }}
      endMonth={latest}
      modifiers={{ marked }}
      modifiersClassNames={{ marked: "agx-day-marked" }}
      classNames={{
        root: "agx-cal relative w-fit text-[12.5px] text-[var(--agx-ink)]",
        months: "relative",
        month: "space-y-2",
        month_caption: "flex h-8 items-center justify-center",
        caption_label: "text-[13px] font-medium",
        nav: "absolute inset-x-0 top-0 z-[1] flex h-8 items-center justify-between",
        button_previous: "flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--agx-ink-2)] hover:bg-black/5 disabled:opacity-30",
        button_next: "flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--agx-ink-2)] hover:bg-black/5 disabled:opacity-30",
        month_grid: "border-collapse",
        weekdays: "",
        weekday: "h-7 w-10 text-[11px] font-normal text-[var(--agx-ink-3)]",
        week: "",
        day: "agx-day h-10 w-10 p-0 text-center",
        day_button: "relative z-[1] mx-auto flex h-8 w-8 items-center justify-center rounded-full tabular-nums",
        range_start: "agx-day-start",
        range_middle: "agx-day-middle",
        range_end: "agx-day-end",
        today: "agx-day-today",
        outside: "agx-day-outside",
        disabled: "agx-day-disabled",
        hidden: "invisible",
      }}
      components={{
        Chevron: ({ orientation }) => (orientation === "left" ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />),
      }}
    />
  );
}
