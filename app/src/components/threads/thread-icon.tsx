import { cn } from "@/utils";

// A thread with no icon still gets a tile of its own: two hues picked from its name, and its first letter, so
// every row in the list is as recognisable as one that ships an icon.
const HUES = [152, 32, 236, 280, 196, 340, 12, 96];
const hueOf = (name: string) => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
};

/** A thread's icon on a squircle tile. `icon` is the data URL its release ships, if any. */
export function ThreadIcon({
  name,
  label,
  icon,
  size = 36,
  className,
}: {
  name: string;
  label: string;
  icon?: string | null;
  size?: number;
  className?: string;
}) {
  const radius = Math.round(size * 0.28);
  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        aria-hidden
        width={size}
        height={size}
        style={{ width: size, height: size, borderRadius: radius }}
        className={cn("shrink-0 outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10", className)}
        draggable={false}
      />
    );
  }
  const hue = hueOf(name);
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        fontSize: Math.round(size * 0.42),
        backgroundImage: `linear-gradient(135deg, oklch(0.78 0.13 ${hue}), oklch(0.52 0.16 ${(hue + 40) % 360}))`,
      }}
      className={cn(
        "grid shrink-0 place-items-center font-outfit font-semibold text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]",
        className,
      )}
    >
      {label.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
