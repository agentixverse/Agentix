// V8 refuses to build a string past its maximum length before allocating anything, so these probes cost no memory.
export default {
  async fetch(req) {
    const probe = (n) => { try { return { n, ok: "x".repeat(n).length }; } catch (e) { return { n, error: e.constructor.name + ": " + e.message }; } };
    return Response.json({ limit_guess: 2 ** 29 - 24, just_over: probe(2 ** 29 - 23), far_over: probe(536870902) });
  },
};
