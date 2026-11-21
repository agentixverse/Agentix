// The sectors read (9.1 A4, plan Q7/Q10): react-query's data states are
// load-bearing for the switcher's heal rule. The server's sentence is the
// detail: an error is never rendered as "empty".
import { useQuery } from "@tanstack/react-query";
import { client, type ApiError } from "../api/client";

export type Sector = {
  id: number;
  name: string;
  mode: "paper" | "live";
  state: "active" | "archived";
};

export function useSectors() {
  return useQuery({
    queryKey: ["sectors"],
    queryFn: async () => {
      try {
        return (await client.request("/sectors")) as Sector[];
      } catch (e) {
        throw e as ApiError;
      }
    },
    staleTime: 5_000,
  });
}
