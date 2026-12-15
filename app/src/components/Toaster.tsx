import type { CSSProperties } from "react";
import { AlertCircle, AlertTriangle } from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * The app's one notification spot: bottom-right, matching the Insights card's width, radius, type and
 * internal Dismiss control on a flat light app surface. Stacks cleanly above Insights when visible, and
 * above the bottom dock on smaller screens.
 */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="light"
      position="bottom-right"
      closeButton
      gap={10}
      offset={{ bottom: 20, right: 20 }}
      mobileOffset={{ bottom: 80, left: 12, right: 12 }}
      swipeDirections={["right"]}
      className="agx-toaster"
      icons={{
        success: null,
        info: null,
        warning: <AlertTriangle className="h-4 w-4 text-[var(--agx-warning)]" strokeWidth={1.8} />,
        error: <AlertCircle className="h-4 w-4 text-[var(--agx-negative)]" strokeWidth={1.8} />,
        close: "Dismiss",
      }}
      style={
        {
          "--width": "320px",
          "--normal-bg": "var(--agx-surface-elevated)",
          "--normal-text": "var(--agx-ink)",
          "--normal-border": "var(--agx-hairline)",
          "--border-radius": "18px",
          "--toast-button-margin-start": "0px",
          "--toast-button-margin-end": "0px",
          fontFamily: "var(--agx-font-sans)",
        } as CSSProperties
      }
      toastOptions={{ closeButtonAriaLabel: "Dismiss notification" }}
      {...props}
    />
  );
}
