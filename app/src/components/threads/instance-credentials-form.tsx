import * as React from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { getApiErrorMessage } from "@/api/client";
import { useDeleteInstanceSecret, useInstanceSecrets, usePutInstanceSecret, type CredentialFieldSpec } from "@/api/hooks/use-thread-registry";
import { Button } from "@/components/atoms/button";
import { Skeleton } from "@/components/atoms/skeleton";

export interface InstanceCredentialsFormProps {
  /** The instance whose secrets these are: an orb's or an installed data thread's. */
  instanceId: number | null;
  /** The fields the thread declares (`capabilities.credentials.fields`). With none, a name/value pair is asked. */
  fields: CredentialFieldSpec[];
  /** Runs after every save, e.g. an orb's connect request. Its failure is shown like a save's. */
  onSaved?: () => Promise<unknown> | void;
  /** Runs after a stored secret is removed, so a live panel can re-read its state. */
  onDeleted?: () => Promise<unknown> | void;
  saveLabel?: string;
  /** Focused when a panel asks to connect. */
  firstInputRef?: React.Ref<HTMLInputElement>;
  /** Shown next to the save button (an orb's "Retry connection"). */
  extra?: React.ReactNode;
}

const INPUT =
  "h-10 w-full rounded-lg border border-input bg-card px-3 text-sm focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none";

/**
 * The host's own credentials form, for orbs and data threads alike (docs/reference/threads/panels.mdx, rule 8).
 * It is drawn outside every panel: a value goes to `PUT /instances/:id/secrets/:name` and is never read back,
 * only the names stored are listed.
 */
export function InstanceCredentialsForm({ instanceId, fields, onSaved, onDeleted, saveLabel = "Save credentials", firstInputRef, extra }: InstanceCredentialsFormProps) {
  const secretsQuery = useInstanceSecrets(instanceId, instanceId !== null);
  const putSecret = usePutInstanceSecret();
  const deleteSecret = useDeleteInstanceSecret();
  const stored = secretsQuery.data?.secrets ?? [];
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [customKey, setCustomKey] = React.useState("");
  const [customValue, setCustomValue] = React.useState("");

  React.useEffect(() => {
    setValues({});
    setCustomKey("");
    setCustomValue("");
  }, [instanceId]);

  const save = (entries: Array<readonly [string, string]>, done: string, reset: () => void) => {
    if (instanceId === null || entries.length === 0) return;
    void Promise.all(entries.map(([name, value]) => putSecret.mutateAsync({ instanceId, name, value })))
      .then(() => onSaved?.())
      .then(() => {
        toast.success(done);
        reset();
      })
      .catch((e: unknown) => toast.error(getApiErrorMessage(e, "Could not save credentials.")));
  };

  const remove = (name: string) => {
    if (instanceId === null) return;
    void deleteSecret
      .mutateAsync({ instanceId, name })
      .then(() => onDeleted?.())
      .then(() => toast.success(`Removed ${name}`))
      .catch((e: unknown) => toast.error(getApiErrorMessage(e, `Could not remove ${name}.`)));
  };

  return (
    <div className="space-y-5" data-testid="instance-credentials">
      {secretsQuery.isLoading ? (
        <div className="space-y-2" data-testid="thread-credentials-skeleton">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-9 w-full rounded-md" />
        </div>
      ) : secretsQuery.isError ? (
        <p className="text-sm text-destructive">{getApiErrorMessage(secretsQuery.error, "Could not load stored credentials.")}</p>
      ) : stored.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Stored credentials ({stored.length})</p>
          <ul className="divide-y divide-border/50 rounded-lg border border-border/60 bg-card/50">
            {stored.map((name) => (
              <li key={name} className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs">
                <span className="truncate font-mono text-foreground">{name}</span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${name}`}
                  disabled={deleteSecret.isPending}
                  onClick={() => remove(name)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No credentials stored yet.</p>
      )}

      {fields.length > 0 ? (
        <div className="space-y-3.5" data-testid="host-secret-form">
          {fields.map((field, idx) => (
            <div key={field.name} className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`secret-${instanceId}-${field.name}`}>
                {field.label}
              </label>
              <input
                ref={idx === 0 ? firstInputRef : undefined}
                id={`secret-${instanceId}-${field.name}`}
                type="password"
                autoComplete="new-password"
                placeholder={field.placeholder ? undefined : field.label}
                value={values[field.name] ?? ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
                className={INPUT}
              />
              {field.placeholder ? <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">{field.placeholder}</p> : null}
            </div>
          ))}
          <div className="flex items-center gap-3 pt-1">
            <Button
              size="sm"
              disabled={instanceId === null || putSecret.isPending || !fields.some((f) => Boolean(values[f.name]?.trim()))}
              className="transition-transform duration-150 active:scale-[0.96]"
              onClick={() =>
                save(
                  fields.map((f) => [f.name, values[f.name]?.trim() ?? ""] as const).filter(([, v]) => v.length > 0),
                  "Credentials saved",
                  () => setValues({}),
                )
              }
            >
              {saveLabel}
            </Button>
            {extra}
          </div>
        </div>
      ) : (
        <div className="space-y-3" data-testid="custom-secret-form">
          <input
            ref={firstInputRef}
            aria-label="Secret name"
            autoComplete="off"
            placeholder="Secret name, e.g. api_key"
            value={customKey}
            onChange={(e) => setCustomKey(e.target.value)}
            className={`${INPUT} font-mono`}
          />
          <input
            aria-label="Secret value"
            type="password"
            autoComplete="new-password"
            placeholder="Secret value"
            value={customValue}
            onChange={(e) => setCustomValue(e.target.value)}
            className={INPUT}
          />
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              disabled={instanceId === null || putSecret.isPending || !customKey.trim() || !customValue}
              onClick={() =>
                save([[customKey.trim(), customValue] as const], `Saved ${customKey.trim()}`, () => {
                  setCustomKey("");
                  setCustomValue("");
                })
              }
            >
              {saveLabel}
            </Button>
            {extra}
          </div>
        </div>
      )}
    </div>
  );
}
