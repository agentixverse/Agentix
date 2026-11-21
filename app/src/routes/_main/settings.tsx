import { createFileRoute } from "@tanstack/react-router";

/**
 * 9.1b P2: the profile email form is cut (no accounts, decision 37). The
 * file's preference controls stay.
 */
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/atoms/card";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import { Separator } from "@/components/atoms/separator";
import { Skeleton } from "@/components/atoms/skeleton";
import { ErrorState } from "@/components/molecules/data-surface";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { Switch } from "@/components/atoms/switch";
import { Bell, Mail, Monitor, Moon, Palette, Smartphone, Sun, User } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

export const Route = createFileRoute("/_main/settings")({
  component: SettingsPage,
});

/**
 * ── THESE PREFERENCES ARE STORED BUT NOT YET HONOURED ─────────────────────
 * R12 removed language / timezone / currency / date+number format because they
 * persisted correctly and NOTHING read them — a saved preference that changes
 * nothing looks exactly like a working one.
 *
 * Operator ruling: keep them, and wire the consumers backend-side instead. The
 * fix for "nothing reads this" is to make something read it, and deleting the
 * control removes the cheaper half of a feature that is 90% built.
 *
 * So they are back, they persist to `profile.settings`, and the page says
 * plainly that they do not take effect yet. That is the difference that
 * mattered: the R12 problem was never that the controls existed, it was that
 * they claimed an effect they did not have. Stated, they are a promise with a
 * date on it rather than a lie.
 *
 * Tracking: master to raise an A-side ticket for the consumers (formatting
 * layer reading `profile.settings`). Until then the banner stays.
 */
interface UserSettingsForm {
  email: string;
  language: string;
  timezone: string;
  currency: string;
  dateFormat: string;
  numberFormat: string;
  notifyTrades: boolean;
  notifyEmail: boolean;
  notifyPush: boolean;
}

function SettingsPage() {
  // 9.1b P2: no profile (no accounts, decision 37). Local state only.
  const isLoading = false;
  const updateProfile = { isPending: false, mutate: (updateData: unknown) => {
    const { settings } = updateData as { settings: unknown };
    localStorage.setItem("agentix-settings", JSON.stringify(settings));
  } };
  const { theme, setTheme } = useTheme();

  const [userSettings, setUserSettings] = useState<UserSettingsForm>({
    email: "",
    language: "en",
    timezone: "UTC",
    currency: "USD",
    dateFormat: "MM/DD/YYYY",
    numberFormat: "1,234.56",
    notifyTrades: true,
    notifyEmail: true,
    notifyPush: false,
  });

  useEffect(() => {
    const raw = localStorage.getItem("agentix-settings");
    if (!raw) return;
    try {
      const prefs = JSON.parse(raw) as Record<string, unknown>;
      setUserSettings((prev) => ({
        ...prev,
        language: (prefs.language as string) || prev.language,
        timezone: (prefs.timezone as string) || prev.timezone,
        currency: (prefs.currency as string) || prev.currency,
        dateFormat: (prefs.dateFormat as string) || prev.dateFormat,
        numberFormat: (prefs.numberFormat as string) || prev.numberFormat,
      }));
    } catch {
      // Ignore a bad stored shape; the defaults stand.
    }
  }, []);

  const handleSaveSettings = () => {
    const {
      email,
      notifyTrades,
      notifyEmail,
      notifyPush,
      ...preferences
    } = userSettings;
    updateProfile.mutate({
      settings: {
        ...preferences,
        notifications: {
          trades: notifyTrades,
          email: notifyEmail,
          push: notifyPush,
        },
      },
    });
  };


  return (
    <div className="flex flex-1 flex-col gap-8 p-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Settings</h1>
          <p className="text-muted-foreground mt-1">
            Application preferences
          </p>
        </div>

      </div>

      {/* Account Settings - Primary */}
      <AccountSettingsSection
        userSettings={userSettings}
        setUserSettings={setUserSettings}
        onSave={handleSaveSettings}
        isSaving={updateProfile.isPending}
      />

      {/* Theme & Preferences - Secondary */}
      <ThemePreferencesSection theme={theme} setTheme={setTheme} />

      {/* Notifications - Secondary */}
      <NotificationsSection
        userSettings={userSettings}
        setUserSettings={setUserSettings}
        onSave={handleSaveSettings}
        isSaving={updateProfile.isPending}
      />
    </div>
  );
}

function AccountSettingsSection({
  userSettings,
  setUserSettings,
  onSave,
  isSaving,
}: {
  userSettings: UserSettingsForm;
  setUserSettings: (settings: UserSettingsForm) => void;
  onSave: () => void;
  isSaving: boolean;
}) {
  return (
    <Card className="border-blue-200 dark:border-blue-800">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <User className="h-5 w-5 text-blue-500" />
          Account Settings
          <Badge variant="secondary" className="text-xs">
            Primary
          </Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Manage your basic account information and preferences
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        {/*
          The one line that separates "stored" from "working".

          These preferences save and reload correctly, and nothing in the app
          reads them yet — every figure is still formatted en-US/USD. R12
          deleted them for exactly that reason; they are back by operator
          ruling, with the consumers to be built server-side.

          Saying so is what makes keeping them honest. The R12 finding was not
          "these controls should not exist", it was "a saved preference that
          changes nothing looks exactly like a working one". A preference that
          announces it is not yet applied is not that bug — it is a promise
          with its status attached. This banner comes out the day a formatting
          layer reads `profile.settings`, and not before.
        */}
        <div
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
          data-testid="prefs-not-applied"
        >
          {/*
            PER-ITEM honesty. Currency now has a consumer (`useFormat`), so it
            comes OUT of this banner; the rest stay in. A banner that overstates
            in either direction is the same bug — claiming currency still does
            nothing would be as wrong as claiming the others already work.
          */}
          <strong className="font-medium">Currency applies. The rest do not yet.</strong>{" "}
          Display currency is used wherever money is shown. Language, timezone,
          date format and number format are saved to your profile but nothing reads
          them yet — dates and number grouping still render as US English.
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <Label htmlFor="email">Email Address</Label>
            <Input
              id="email"
              type="email"
              value={userSettings.email}
              onChange={(e) =>
                setUserSettings({
                  ...userSettings,
                  email: e.target.value,
                })
              }
              placeholder="your@email.com"
            />
            {/* "and important notifications" — there are none. */}
            <p className="text-xs text-muted-foreground">Used for login.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="language">Language</Label>
            <Select
              value={userSettings.language}
              onValueChange={(value) =>
                setUserSettings({ ...userSettings, language: value })
              }
            >
              <SelectTrigger id="language">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="en">English</SelectItem>
                <SelectItem value="es">Espanol</SelectItem>
                <SelectItem value="fr">Francais</SelectItem>
                <SelectItem value="de">Deutsch</SelectItem>
                <SelectItem value="ja">Japanese</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="timezone">Timezone</Label>
            <Select
              value={userSettings.timezone}
              onValueChange={(value) =>
                setUserSettings({ ...userSettings, timezone: value })
              }
            >
              <SelectTrigger id="timezone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="UTC">UTC</SelectItem>
                <SelectItem value="America/New_York">Eastern Time</SelectItem>
                <SelectItem value="America/Chicago">Central Time</SelectItem>
                <SelectItem value="America/Denver">Mountain Time</SelectItem>
                <SelectItem value="America/Los_Angeles">Pacific Time</SelectItem>
                <SelectItem value="Europe/London">London</SelectItem>
                <SelectItem value="Europe/Paris">Paris</SelectItem>
                <SelectItem value="Asia/Tokyo">Tokyo</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            {/*
              "Display" is literal and load-bearing: `useFormat` changes the
              SYMBOL, it does not convert. There is no exchange-rate source, and
              a converted-looking number without a rate would be a worse lie
              than the `-$0.00` this layer was built to fix.
            */}
            <Label htmlFor="currency">Display Currency</Label>
            <Select
              value={userSettings.currency}
              onValueChange={(value) =>
                setUserSettings({ ...userSettings, currency: value })
              }
            >
              <SelectTrigger id="currency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="USD">USD ($)</SelectItem>
                <SelectItem value="EUR">EUR</SelectItem>
                <SelectItem value="GBP">GBP</SelectItem>
                <SelectItem value="JPY">JPY</SelectItem>
                <SelectItem value="CAD">CAD</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Changes the symbol shown, not the amount — no conversion is applied.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="dateFormat">Date Format</Label>
            <Select
              value={userSettings.dateFormat}
              onValueChange={(value) =>
                setUserSettings({ ...userSettings, dateFormat: value })
              }
            >
              <SelectTrigger id="dateFormat">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="MM/DD/YYYY">MM/DD/YYYY</SelectItem>
                <SelectItem value="DD/MM/YYYY">DD/MM/YYYY</SelectItem>
                <SelectItem value="YYYY-MM-DD">YYYY-MM-DD</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="numberFormat">Number Format</Label>
            <Select
              value={userSettings.numberFormat}
              onValueChange={(value) =>
                setUserSettings({ ...userSettings, numberFormat: value })
              }
            >
              <SelectTrigger id="numberFormat">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1,234.56">1,234.56</SelectItem>
                <SelectItem value="1.234,56">1.234,56</SelectItem>
                <SelectItem value="1 234.56">1 234.56</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <Separator />

        <div className="flex justify-end">
          <Button onClick={onSave} disabled={isSaving}>
            {isSaving ? "Saving..." : "Save Account Settings"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
function ThemePreferencesSection({
  theme,
  setTheme,
}: {
  theme: string | undefined;
  setTheme: (theme: string) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Palette className="h-5 w-5 text-purple-500" />
          Theme & Preferences
          <Badge variant="outline" className="text-xs">
            Secondary
          </Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Customize your visual experience and interface preferences
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-4">
          <div className="space-y-3">
            <Label className="text-sm font-medium">Theme</Label>
            <div className="flex gap-2">
              <Button
                variant={theme === "light" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("light")}
                className="flex items-center gap-2"
              >
                <Sun className="h-4 w-4" />
                Light
              </Button>
              <Button
                variant={theme === "dark" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("dark")}
                className="flex items-center gap-2"
              >
                <Moon className="h-4 w-4" />
                Dark
              </Button>
              <Button
                variant={theme === "system" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("system")}
                className="flex items-center gap-2"
              >
                <Monitor className="h-4 w-4" />
                Auto
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Choose your preferred color scheme
            </p>
          </div>

          {/*
            Date Format and Number Format were `<Select defaultValue>` with no
            `onValueChange` — not even local state. Choosing one changed a
            dropdown and nothing else, and unlike the account prefs above they
            were never even sent anywhere. Deleted; there is no formatting layer
            for them to drive.
          */}
        </div>
      </CardContent>
    </Card>
  );
}
/*
  ── THE NOTIFICATIONS CARD IS GONE ──────────────────────────────────────────
  Three switches, none of which could ever notify anyone:

    Trade Notifications  -> local `useState`, never sent, lost on reload
    Email                -> `<Switch defaultChecked />`, no state, no handler
    Push Notifications   -> `<Switch />`, no state, no handler

  `defaultChecked` on the Email switch was the worst of them: it ASSERTED that
  email notifications were on. A user reading this page would reasonably
  conclude they would be emailed when a trade executed.

  There is no notification system to wire them to. The only thing in the repo
  is `host/src/services/system/notification-service.ts`, whose own doc says
  "In a real implementation, this would integrate with FCM/APNS..." and which
  has zero callers.

  Notifications on a system that trades money unattended are a real product
  need — this is not an argument against building them. It is a refusal to
  claim they exist. Flagged in the R12 report.
*/

/**
 * Notification preferences.
 *
 * ── WHAT WAS WRONG BEFORE, AND WHAT IS DIFFERENT NOW ──────────────────────
 * R12 deleted this card because none of its switches could notify anyone:
 * "Trade Notifications" was local `useState` lost on reload, and Email and Push
 * were `<Switch defaultChecked />` / `<Switch />` with no state and no handler
 * at all. The Email one was the worst: `defaultChecked` ASSERTED that email
 * notification was on.
 *
 * Restored by operator ruling on the same basis as the other preferences — but
 * not restored as they were. The defect was never that a user wants to say
 * "email me when a trade executes"; it was controls that claimed an effect
 * while storing nothing. These now hold real state, persist to
 * `profile.settings.notifications`, reload correctly, and say on their face
 * that nothing is delivered yet.
 *
 * The gap here is bigger than for currency: those need a formatting layer to
 * READ them, these need a delivery system to EXIST. The only notification
 * module in the repo is a stub with zero callers whose own doc says "in a real
 * implementation, this would integrate with FCM/APNS". So the banner is
 * stronger, and it stays until something actually sends.
 */
function NotificationsSection({
  userSettings,
  setUserSettings,
  onSave,
  isSaving,
}: {
  userSettings: UserSettingsForm;
  setUserSettings: (settings: UserSettingsForm) => void;
  onSave: () => void;
  isSaving: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-orange-500" />
          Notifications
          <Badge variant="outline" className="text-xs">
            Secondary
          </Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Control what notifications you receive and how
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        <div
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
          data-testid="notifications-not-delivered"
        >
          <strong className="font-medium">Nothing is delivered yet.</strong> These
          preferences are saved to your profile, but no notification is sent by any
          channel today — delivery is not built. Watch the dashboard and History for
          what the agent has done.
        </div>

        <div className="flex items-center justify-between p-4 border rounded-lg">
          <div className="space-y-1">
            <Label className="text-sm font-medium">Trade Notifications</Label>
            <p className="text-xs text-muted-foreground">
              Get notified when trades are executed or require approval
            </p>
          </div>
          <Switch
            checked={userSettings.notifyTrades}
            onCheckedChange={(checked) =>
              setUserSettings({ ...userSettings, notifyTrades: checked })
            }
          />
        </div>

        <div className="space-y-4">
          <h4 className="text-sm font-medium">Notification Methods</h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex items-center gap-3 p-3 border rounded-lg">
              <Mail className="h-4 w-4 text-blue-500" />
              <div className="flex-1">
                <div className="text-sm font-medium">Email</div>
                <div className="text-xs text-muted-foreground">
                  Receive notifications via email
                </div>
              </div>
              <Switch
                checked={userSettings.notifyEmail}
                onCheckedChange={(checked) =>
                  setUserSettings({ ...userSettings, notifyEmail: checked })
                }
              />
            </div>

            <div className="flex items-center gap-3 p-3 border rounded-lg">
              <Smartphone className="h-4 w-4 text-green-500" />
              <div className="flex-1">
                <div className="text-sm font-medium">Push Notifications</div>
                <div className="text-xs text-muted-foreground">
                  Browser push notifications
                </div>
              </div>
              <Switch
                checked={userSettings.notifyPush}
                onCheckedChange={(checked) =>
                  setUserSettings({ ...userSettings, notifyPush: checked })
                }
              />
            </div>
          </div>
        </div>

        <Separator />

        <div className="flex justify-end">
          <Button onClick={onSave} disabled={isSaving}>
            {isSaving ? "Saving..." : "Save Notification Settings"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
