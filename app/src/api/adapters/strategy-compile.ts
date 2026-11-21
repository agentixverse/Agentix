/**
 * compile / approve / deploy — against the live host.
 *
 * This started the round as a mock seam, because A was building the pipeline in
 * parallel. The contract landed mid-round (`8b16cdf`, relayed by the master),
 * so the mock is gone rather than kept "until convenient": a stub that outlives
 * its endpoint is the skeleton the operator's R5 ruling was about.
 *
 * ── REFUSALS ARE NOT ERRORS ───────────────────────────────────────────────
 * Every non-2xx here is a rule holding, not a fault: 422 invalid, 422
 * all-entries-inert, 409 folder changed, 409 sector occupied, 400 unapproved.
 * They are parsed into typed refusals and handed to the UI as VALUES, not
 * thrown into `QueryState.error` — because `ErrorState` says "this surface
 * could not load", and a strategy that was correctly refused loaded fine.
 *
 * That distinction is the same one this codebase keeps rediscovering: R6's
 * `undefined` meaning both failed and empty, R7's `catch` meaning both rejected
 * and unreachable. "Declined" and "broken" are the pair here.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import api from "@/api/client";
import { toQueryState, type QueryState } from "@/api/query-state";
import type {
  CompilationRecord,
  CompileRefusal,
  Deployment,
  DeploymentStatus,
  GateRefusal,
  UndeployChoice,
  UndeployOpenPosition,
  UndeployRefusal,
  UndeployResult,
} from "@/types/strategy-compile";

/* ────────────────────────── refusal parsing ──────────────────────────── */

interface RefusalBody {
  error?: string;
  message?: string;
  code?: string;
  missing?: string[];
  details?: {
    open_positions?: UndeployOpenPosition[];
    choices?: UndeployChoice[];
    /** Sector-occupied 409: the host's next step, and who is occupying. */
    remedy?: string;
    deployed_strategy_status?: DeploymentStatus;
  };
}

// 9.1b P2: 10.1c owns the strategies half of this adapter; P2 de-axiosifies
// only: the new client throws ApiError with `.status` and `.detail`, and a
// transport failure has no status (the old axios `error.response` was the
// same division). `detail` is the refusal body.
function body(error: unknown): { status: number; data: RefusalBody } | null {
  const e = error as { status?: number; detail?: unknown } | undefined;
  if (e === null || e === undefined || typeof e.status !== "number") return null;
  return { status: e.status, data: (e.detail as RefusalBody) ?? {} };
}

const say = (data: RefusalBody, fallback: string) =>
  data.error ?? data.message ?? fallback;

/**
 * 422 arrives for two unrelated reasons and they need different buttons, so the
 * discriminator is the host's `code` when it sends one and `missing[]` when it
 * does not — an invalid folder always has missing irreducibles, an all-inert
 * one never does (it is valid; it just can't ever enter).
 */
function asCompileRefusal(error: unknown): CompileRefusal | null {
  const response = body(error);
  if (!response || response.status !== 422) return null;
  const { data } = response;

  const inert =
    data.code === "all_entries_inert" ||
    (!data.missing?.length && /inert|never enter/i.test(say(data, "")));

  if (inert) {
    return {
      kind: "all_entries_inert",
      message: say(
        data,
        "Every entry condition references an unpinned probe, so this compiles to a strategy that can never enter."
      ),
    };
  }
  return {
    kind: "invalid",
    message: say(data, "This strategy is not complete enough to compile."),
    missing: data.missing ?? [],
  };
}

/**
 * The 409 body carrying open positions, or `null` if this is a different 409.
 *
 * ── WHY THIS IS A SHAPE TEST AND NOT ANOTHER REGEX ────────────────────────
 * Three unrelated refusals now share status 409 — sector occupied, folder
 * drift, and "you still hold positions" — and until this round the classifier
 * told them apart by running `/sector/i` over the host's PROSE, defaulting to
 * folder drift.
 *
 * A's §4 landed a 409 reading "This strategy holds 1 open position(s). Close
 * them now, or keep them managed until they exit on their own?" The word
 * "sector" does not appear in it, so it fell through to the default and the
 * user was told:
 *
 *     "This strategy changed since this compile — recompile before continuing."
 *
 * Which is not merely unhelpful — it is a confident, specific, WRONG
 * instruction, sending someone to recompile a strategy that has nothing wrong
 * with it while their open positions go unmentioned. The classifier did not
 * break; it answered a question it was never able to answer, and got away with
 * it for as long as there were only two cases.
 *
 * `details.open_positions` is a fact about the payload. Prose is not a
 * discriminator, and a regex over someone else's sentences is a coupling to
 * their copy-editing.
 */
function asUndeployRefusal(error: unknown): UndeployRefusal | null {
  const response = body(error);
  if (!response || response.status !== 409) return null;

  const details = response.data.details;
  if (!details || !Array.isArray(details.open_positions)) return null;

  return {
    message: say(response.data, "This strategy still holds open positions."),
    open_positions: details.open_positions,
    // The host sends both choices; we render what it offers rather than
    // hardcoding a menu that could drift away from what it will accept.
    choices:
      Array.isArray(details.choices) && details.choices.length > 0
        ? details.choices
        : ["close_now", "keep_managed"],
  };
}

function asGateRefusal(error: unknown): GateRefusal | null {
  const response = body(error);
  if (!response) return null;
  const { status, data } = response;

  if (status === 409) {
    // Positions-held is not a gate refusal — it is a question, handled by
    // `useUndeploy`. Falling through to the prose test below would classify it
    // as drift, which is the bug this ordering exists to prevent.
    if (asUndeployRefusal(error)) return null;

    const occupied =
      data.code === "sector_already_deployed" ||
      /sector/i.test(say(data, ""));
    return occupied
      ? {
          kind: "sector_occupied",
          message: say(
            data,
            "This sector already has a deployed strategy."
          ),
          /*
            The remedy is the host's, because it DEPENDS on the occupier's
            state and the app cannot know it. This was dropped entirely until
            R34 — and the fallback sentence it fell back to said "Un-deploy it
            first", which for a winding-down occupier names a button that is
            disabled precisely because undeploying is already underway.
          */
          remedy: data.details?.remedy ?? null,
          occupierStatus: data.details?.deployed_strategy_status ?? null,
        }
      : {
          kind: "folder_drift",
          message: say(
            data,
            "This strategy changed since this compile — recompile before continuing."
          ),
        };
  }
  if (status === 400) {
    return {
      kind: "not_approved",
      message: say(data, "Approval is the human gate — approve this compile first."),
    };
  }
  return null;
}

/* ─────────────────────────────── reads ───────────────────────────────── */

/** Newest first, per the contract. `null` when nothing has been compiled. */
export function useCompilations(
  strategyId: number | null
): QueryState<CompilationRecord[]> {
  const query = useQuery({
    queryKey: ["strategy", strategyId, "compilations"],
    queryFn: async (): Promise<CompilationRecord[]> => {
      const { data } = await api.get<{ compilations: CompilationRecord[] }>(
        `/strategies/${strategyId}/compilations`
      );
      return data.compilations;
    },
    enabled: strategyId !== null,
  });

  return toQueryState(query, "Could not load this strategy's compile history.");
}

export function useDeployment(strategyId: number | null): QueryState<Deployment> {
  const query = useQuery({
    queryKey: ["strategy", strategyId, "deployment"],
    queryFn: async (): Promise<Deployment> => {
      const { data } = await api.get<{ deployment: Deployment }>(
        `/strategies/${strategyId}/deployment`
      );
      return data.deployment;
    },
    enabled: strategyId !== null,
  });

  return toQueryState(query, "Could not load this strategy's deployment state.");
}

/* ────────────────────────────── writes ───────────────────────────────── */

function useInvalidateStrategy(strategyId: number | null) {
  const client = useQueryClient();
  return React.useCallback(() => {
    void client.invalidateQueries({ queryKey: ["strategy", strategyId] });
  }, [client, strategyId]);
}

export function useCompile(strategyId: number | null) {
  const invalidate = useInvalidateStrategy(strategyId);
  const [refusal, setRefusal] = React.useState<CompileRefusal | null>(null);

  const mutation = useMutation({
    mutationFn: async (): Promise<{
      compilation: CompilationRecord;
      reused: boolean;
    }> => {
      const { data } = await api.post<{
        compilation: CompilationRecord;
        reused: boolean;
      }>(`/strategies/${strategyId}/compile`);
      return data;
    },
    onMutate: () => setRefusal(null),
    onError: (error) => setRefusal(asCompileRefusal(error)),
    onSuccess: invalidate,
  });

  return {
    compile: () => mutation.mutate(),
    isPending: mutation.isPending,
    /** `true` when the folder was unchanged and the host returned the existing record. */
    reused: mutation.data?.reused ?? false,
    refusal,
    dismissRefusal: () => setRefusal(null),
  };
}

/**
 * approve / deploy / un-deploy.
 *
 * One hook because Table 2 is one table: the refusals reference each other
 * (deploy refuses when unapproved, and folder drift blocks both), and splitting
 * them would put a shared rule in three places.
 */
export function useCompilationGates(strategyId: number | null) {
  const invalidate = useInvalidateStrategy(strategyId);
  const [refusal, setRefusal] = React.useState<GateRefusal | null>(null);

  const run = (path: string) =>
    api
      .post(path)
      .then(() => {
        setRefusal(null);
        invalidate();
      })
      .catch((error: unknown) => {
        const parsed = asGateRefusal(error);
        // A refusal we cannot classify is not silently swallowed — it surfaces
        // with the server's own words, because an unexplained no-op button is
        // worse than an ugly message.
        setRefusal(
          parsed ?? {
            kind: "folder_drift",
            message:
              body(error)?.data.error ??
              "The host refused this action and gave no reason.",
          }
        );
      });

  return {
    approve: (compilationId: number) =>
      void run(`/strategies/${strategyId}/compilations/${compilationId}/approve`),
    deploy: (compilationId: number) =>
      void run(`/strategies/${strategyId}/compilations/${compilationId}/deploy`),
    refusal,
    dismissRefusal: () => setRefusal(null),
  };
}

/**
 * ── UNDEPLOY IS A CONVERSATION, NOT A BUTTON ──────────────────────────────
 *
 * It left `useCompilationGates` because it no longer has that shape. The other
 * two gates are fire-and-forget with a refusal banner if the host says no.
 * This one can ask a question back, and the question is about money the user
 * currently has at risk.
 *
 * Three states, kept apart on purpose:
 *
 *   `question`  the host refused and told us what it holds. NOT an error — the
 *               system worked and is asking. Rendering it in the red refusal
 *               banner would be the same category mistake `GateRefusal` was
 *               built to avoid, one level up.
 *   `outcome`   the user chose and the host acted. Held rather than dismissed
 *               because `close_now` CAN PARTIALLY SUCCEED, and "it worked" is
 *               not a truthful summary of two closed and one refused.
 *   `error`     something actually went wrong.
 *
 * The outcome is deliberately NOT auto-dismissed. A dialog that closes itself
 * on success trains you to believe the success; when the answer is "two of
 * three", the user has to read it.
 */
export function useUndeploy(strategyId: number | null) {
  const invalidate = useInvalidateStrategy(strategyId);
  const [question, setQuestion] = React.useState<UndeployRefusal | null>(null);
  const [outcome, setOutcome] = React.useState<UndeployResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [isPending, setPending] = React.useState(false);

  const call = React.useCallback(
    async (choice?: UndeployChoice) => {
      if (strategyId === null) return;
      setPending(true);
      setError(null);
      try {
        const { data } = await api.post<UndeployResult>(
          `/strategies/${strategyId}/undeploy`,
          choice ? { choice } : {}
        );
        setQuestion(null);
        setOutcome(data);
        invalidate();
      } catch (caught) {
        const asks = asUndeployRefusal(caught);
        if (asks) {
          // The refusal IS the dialog's content. No second fetch: a re-read
          // could return a different set of positions than the one the host
          // refused, and the user would be answering about a list they were
          // never shown.
          setQuestion(asks);
        } else {
          setError(
            body(caught)?.data.error ??
              "The host refused to un-deploy and gave no reason."
          );
        }
      } finally {
        setPending(false);
      }
    },
    [strategyId, invalidate]
  );

  return {
    /** Ask. With no open positions this simply undeploys. */
    start: () => void call(),
    /** Answer, once the user has read what is held. */
    choose: (choice: UndeployChoice) => void call(choice),
    question,
    outcome,
    error,
    isPending,
    dismiss: () => {
      setQuestion(null);
      setOutcome(null);
      setError(null);
    },
  };
}
