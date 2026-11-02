import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

// "It's on localhost" is not authority: any process, or any web page you have open, can reach
// loopback, which is how the old app let anything rewrite anything (07 F01). Every route that
// reads or changes the tradespace needs this token. Mode 0600: only you can read the file.
export function loadToken(path: string): string {
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  writeFileSync(path, token, { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
  return token;
}
