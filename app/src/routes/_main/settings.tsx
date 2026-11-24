import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Monitor, Moon, Palette, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { client } from "@/api/client";
import { useApiError } from "@/api/use-api-error";
import { Button } from "@/components/atoms/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/atoms/card";
import { Label } from "@/components/atoms/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { isChoice, noneText, putBody } from "@/controls/price-source";

export const Route = createFileRoute("/_main/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  const { theme, setTheme } = useTheme();
  const queryClient = useQueryClient();
  const priceError = useApiError();
  const [priceThread, setPriceThread] = useState("");
  const [currency, setCurrency] = useState("USD");

  const priceSource = useQuery({
    queryKey: ["price_source"],
    queryFn: async () => (await client.request("/price_source")) as { thread: string | null },
  });
  const priceThreads = useQuery({
    queryKey: ["threads"],
    queryFn: async () =>
      (await client.request("/threads")) as { name: string; capabilities?: { market_data?: { quotes?: boolean } } }[],
  });
  const choosePriceSource = useMutation({
    mutationFn: (name: string) => client.request("/price_source", { method: "PUT", body: putBody(name) }),
    onSuccess: (_data, name) => {
      priceError.clear();
      setPriceThread("");
      toast.success(`Price source set to ${name}`);
      void queryClient.invalidateQueries({ queryKey: ["price_source"] });
    },
    onError: priceError.set,
  });

  useEffect(() => {
    const raw = localStorage.getItem("agentix-settings");
    if (!raw) return;
    try {
      const prefs = JSON.parse(raw) as Record<string, unknown>;
      if (typeof prefs.currency === "string" && prefs.currency) {
        setCurrency(prefs.currency);
      }
    } catch {
      // Ignore malformed local storage
    }
  }, []);

  const handleSaveCurrency = (next: string) => {
    setCurrency(next);
    localStorage.setItem("agentix-settings", JSON.stringify({ currency: next }));
    toast.success(`Display currency set to ${next}`);
  };

  const currentPriceSource = priceSource.data?.thread ?? null;
  const priceChoices = (priceThreads.data ?? []).filter(isChoice);

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Host valuation source and local display preferences
        </p>
      </div>

      {/* Price Source */}
      <Card data-testid="settings-price-source">
        <CardHeader>
          <CardTitle className="text-lg">Price Source</CardTitle>
          <CardDescription>
            Choose which installed thread provides USD valuation quotes for sectors and orbs.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {currentPriceSource
              ? `Prices come from ${currentPriceSource}.`
              : `${noneText()} Nothing is priced in USD until one is.`}
          </p>
          <form
            className="flex items-center gap-2 max-w-md"
            onSubmit={(e) => {
              e.preventDefault();
              if (priceThread.trim()) choosePriceSource.mutate(priceThread.trim());
            }}
          >
            <select
              value={priceThread}
              onChange={(e) => setPriceThread(e.target.value)}
              className="flex-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm"
              aria-label="Price source thread"
            >
              <option value="">Choose a thread</option>
              {priceChoices.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
            <Button type="submit" size="sm" disabled={choosePriceSource.isPending || !priceThread}>
              {choosePriceSource.isPending ? "Saving…" : "Choose"}
            </Button>
          </form>
          {priceError.value ? (
            <p className="text-xs text-destructive">{priceError.value.detail ?? priceError.value.message}</p>
          ) : null}
        </CardContent>
      </Card>

      {/* Display Currency */}
      <Card data-testid="settings-currency">
        <CardHeader>
          <CardTitle className="text-lg">Display Currency</CardTitle>
          <CardDescription>
            Changes the currency symbol shown in the UI (no FX conversion is applied).
          </CardDescription>
        </CardHeader>
        <CardContent className="max-w-xs space-y-2">
          <Label htmlFor="display-currency">Currency</Label>
          <Select value={currency} onValueChange={handleSaveCurrency}>
            <SelectTrigger id="display-currency">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="USD">USD ($)</SelectItem>
              <SelectItem value="EUR">EUR (€)</SelectItem>
              <SelectItem value="GBP">GBP (£)</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {/* Appearance */}
      <Card data-testid="settings-appearance">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Palette className="h-4 w-4" />
            Appearance
          </CardTitle>
          <CardDescription>Choose light, dark, or system color scheme.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button
            variant={theme === "light" ? "default" : "outline"}
            size="sm"
            onClick={() => setTheme("light")}
          >
            <Sun className="mr-1.5 h-4 w-4" />
            Light
          </Button>
          <Button
            variant={theme === "dark" ? "default" : "outline"}
            size="sm"
            onClick={() => setTheme("dark")}
          >
            <Moon className="mr-1.5 h-4 w-4" />
            Dark
          </Button>
          <Button
            variant={theme === "system" ? "default" : "outline"}
            size="sm"
            onClick={() => setTheme("system")}
          >
            <Monitor className="mr-1.5 h-4 w-4" />
            System
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
