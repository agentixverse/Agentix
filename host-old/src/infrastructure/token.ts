import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

// "It's on localhost" is not authority: any process, or any web page you have open, can reach
// loopback, which is how the old app let anything rewrite anything (07 F01). Every route that
// reads or changes the tradespace needs this token. Mode 0600: only you can read the file.
//
// Written whole, by rename. A crash mid-write must not leave an empty token, which would match
// a request with an empty one.
export function loadToken(path: string): string {
  if (existsSync(path)) {
    const token = readFileSync(path, "utf8").trim();
    if (token.length >= 32) {
      chmodSync(path, 0o600);
      return token;
    }
  }
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const temp = `${path}.partial`;
  writeFileSync(temp, token, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
  return token;
}
