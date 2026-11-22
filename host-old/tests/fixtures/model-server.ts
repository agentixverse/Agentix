// Shared scripted OpenAI-compatible model server for Tier 2a and Tier 3 agent/compliance tests.
export type ScriptedCall = { tool: string; args: object };

export type ModelServer = {
  port: number;
  url: string;
  asked: any[];
  env: (extra?: Record<string, string>) => Record<string, string>;
  setHandler: (fn: (body: any, asked: any[]) => Response | Promise<Response>) => void;
  reset: () => void;
  stop: () => void;
};

export const completion = (message: object, finish = "stop") =>
  Response.json({
    id: "c",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });

export const messageText = (m: any) =>
  typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? "");

export function startModelServer(): ModelServer {
  const asked: any[] = [];
  let handler: (body: any, asked: any[]) => Response | Promise<Response> = () =>
    completion({ content: "noted" });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as any;
      asked.push(body);
      return handler(body, asked);
    },
  });

  const url = `http://127.0.0.1:${server.port}/v1`;
  return {
    port: server.port!,
    url,
    asked,
    env: (extra = {}) => ({
      AGENTIX_MODEL: "fake/m",
      AGENTIX_MODEL_URL: url,
      AGENTIX_MODEL_KEY: "x",
      ...extra,
    }),
    setHandler: (fn) => {
      handler = fn;
    },
    reset: () => {
      asked.length = 0;
      handler = () => completion({ content: "noted" });
    },
    stop: () => server.stop(true),
  };
}
