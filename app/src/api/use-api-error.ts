// The surface-level error state (9.1 A4): the server's sentence is carried
// verbatim by ApiError.detail — the surface supplies the headline, the detail
// is never rewritten here. Used by the create-sector form.
import { useState } from "react";
import type { ApiError } from "./client";

export function useApiError() {
  const [value, setValue] = useState<ApiError | null>(null);
  return {
    value,
    set: (error: unknown) => setValue(error as ApiError),
    clear: () => setValue(null),
  };
}
