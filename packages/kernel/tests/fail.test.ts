import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { FailPointError, failPoint, setFailPoints } from "@agentix/kernel";

describe("fail points", () => {
  test("off, a fail point does nothing", () => {
    setFailPoints("");
    expect(() => failPoint("door.between-writes")).not.toThrow();
  });

  test("error throws, naming the point; others stay off", () => {
    setFailPoints("door.between-writes=error(disk full); other=off");
    expect(() => failPoint("door.between-writes")).toThrow(new FailPointError("fail point door.between-writes: disk full"));
    expect(() => failPoint("other")).not.toThrow();
    setFailPoints("");
  });

  test("delay holds the caller", () => {
    setFailPoints("slow=delay(40)");
    const t = performance.now();
    failPoint("slow");
    expect(performance.now() - t).toBeGreaterThanOrEqual(35);
    setFailPoints("");
  });

  test("a spec that isn't name=action, or an action that doesn't exist, is refused", () => {
    expect(() => setFailPoints("nonsense")).toThrow();
    expect(() => setFailPoints("x=explode")).toThrow();
  });

  test("crash is a real kill, read from AGENTIX_FAIL_POINTS: nothing after it runs", async () => {
    const index = join(import.meta.dir, "../src/index.ts");
    const proc = Bun.spawn(["bun", "-e", `import { failPoint } from ${JSON.stringify(index)}; failPoint("x"); console.log("ran on");`], {
      env: { ...process.env, AGENTIX_FAIL_POINTS: "x=crash" },
      stdout: "pipe",
    });
    await proc.exited;
    expect(proc.signalCode).toBe("SIGKILL");
    expect(await new Response(proc.stdout).text()).toBe("");
  });
});
