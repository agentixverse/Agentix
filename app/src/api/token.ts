// One place the token's lifecycle lives (9.1 Q3): read from the address the host
// printed (`#token=<token>`), kept for the tab in sessionStorage, then stripped
// from the address bar so it never sits in history, a bookmark or a Referer.
// `location.href.replace(/#$/, "")` looks like a strip and is not (spike 1): the
// `#` in `#token=x` is not at end-of-string. Splitting on `#` is.
const KEY = "agentix.token";

export function tokenFromFragment(): string | null {
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  return token && token.length > 0 ? token : null;
}

export function stripFragment() {
  history.replaceState(null, "", location.href.split("#")[0]);
}

export function setToken(token: string) {
  sessionStorage.setItem(KEY, token);
}

export function getToken(): string | null {
  return sessionStorage.getItem(KEY);
}

export function clearToken() {
  sessionStorage.removeItem(KEY);
}
