export interface LandingOptions {
  brandDomain?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Self-contained single-origin onboarding & automatic resume page.
 */
export function renderLandingHtml(opts: LandingOptions = {}): string {
  const domain = escapeHtml(opts.brandDomain ?? "agentixverse.tech");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Agentix Alpha Demo</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0d12;
      --card: #131722;
      --border: #242b3d;
      --fg: #eef2ff;
      --muted: #94a3b8;
      --accent: #6366f1;
      --accent-hover: #818cf8;
      --danger: #f87171;
      --warn-bg: rgba(245, 158, 11, 0.1);
      --warn-border: rgba(245, 158, 11, 0.35);
      --warn-fg: #fcd34d;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--bg);
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 28px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
    }
    h1 {
      margin: 0 0 8px;
      font-size: 22px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }
    p.sub {
      margin: 0 0 20px;
      color: var(--muted);
      font-size: 14px;
      line-height: 1.5;
    }
    label.field {
      display: block;
      font-size: 13px;
      color: var(--muted);
      margin-bottom: 6px;
    }
    input[type="email"] {
      width: 100%;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: #0d1018;
      color: var(--fg);
      font-size: 14px;
      margin-bottom: 16px;
    }
    .notice {
      background: var(--warn-bg);
      border: 1px solid var(--warn-border);
      color: var(--warn-fg);
      border-radius: 8px;
      padding: 12px;
      font-size: 13px;
      line-height: 1.45;
      margin-bottom: 16px;
    }
    .consent {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      font-size: 13px;
      color: var(--fg);
      margin-bottom: 20px;
      cursor: pointer;
    }
    .consent input { margin-top: 2px; }
    button {
      width: 100%;
      padding: 11px 16px;
      border: 0;
      border-radius: 8px;
      background: var(--accent);
      color: #fff;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover:not(:disabled) { background: var(--accent-hover); }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .status {
      margin-top: 14px;
      font-size: 13px;
      color: var(--muted);
      min-height: 18px;
    }
    .status.error { color: var(--danger); }
  </style>
</head>
<body>
  <main class="card">
    <h1>Agentix Alpha Demo</h1>
    <p class="sub">
      Launch your isolated browser-bound Agentix workspace on <strong>${domain}</strong>.
    </p>
    <form id="provision-form">
      <label class="field" for="email">Email (for alpha updates &amp; notices)</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@example.com" />

      <div class="notice">
        <strong>3-Day Alpha Workspace:</strong> Workspaces are only guaranteed for 3 days and may be wiped or broken without notice. Do not deposit funds you cannot afford to lose.
      </div>

      <label class="consent">
        <input id="consent" name="consent" type="checkbox" required />
        <span>I understand my workspace expires and is deleted after 3 days.</span>
      </label>

      <button id="submit-btn" type="submit">Launch Workspace</button>
      <div id="status" class="status" role="status" aria-live="polite"></div>
    </form>
  </main>

  <script>
    (function () {
      const DB_NAME = "agentix-demo-auth";
      const STORE_NAME = "keys";
      const KEY_ID = "workspace-ecdsa-p256";

      const form = document.getElementById("provision-form");
      const emailInput = document.getElementById("email");
      const consentInput = document.getElementById("consent");
      const submitBtn = document.getElementById("submit-btn");
      const statusEl = document.getElementById("status");

      function setStatus(msg, isError) {
        statusEl.textContent = msg;
        statusEl.className = isError ? "status error" : "status";
      }

      function bytesToB64(bytes) {
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
      }

      function b64ToBytes(b64) {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }

      function openDb() {
        return new Promise((resolve, reject) => {
          const req = indexedDB.open(DB_NAME, 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(STORE_NAME)) {
              req.result.createObjectStore(STORE_NAME);
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      }

      async function loadKeyRecord() {
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readonly");
          const req = tx.objectStore(STORE_NAME).get(KEY_ID);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => reject(req.error);
        });
      }

      async function saveKeyRecord(record) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).put(record, KEY_ID);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }

      async function getOrCreateKeyRecord() {
        const existing = await loadKeyRecord();
        if (existing && existing.privateKey && existing.publicKeyJwk) {
          return existing;
        }
        const pair = await crypto.subtle.generateKey(
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["sign", "verify"]
        );
        const publicKeyJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
        const record = {
          privateKey: pair.privateKey,
          publicKeyJwk: {
            kty: publicKeyJwk.kty,
            crv: publicKeyJwk.crv,
            x: publicKeyJwk.x,
            y: publicKeyJwk.y,
          },
        };
        await saveKeyRecord(record);
        return record;
      }

      async function establishSession(record) {
        const chRes = await fetch("/provision/challenge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publicKeyJwk: record.publicKeyJwk }),
        });
        if (!chRes.ok) {
          return { ok: false, status: chRes.status };
        }
        const ch = await chRes.json();
        const nonceBytes = b64ToBytes(ch.nonceB64);
        const sigBuf = await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          record.privateKey,
          nonceBytes
        );
        const sigB64 = bytesToB64(new Uint8Array(sigBuf));
        const sessRes = await fetch("/provision/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ challengeId: ch.challengeId, signatureB64: sigB64 }),
        });
        if (!sessRes.ok) {
          return { ok: false, status: sessRes.status };
        }
        return { ok: true, status: 200 };
      }

      async function tryAutoResume() {
        try {
          const existing = await loadKeyRecord();
          if (!existing || !existing.privateKey || !existing.publicKeyJwk) return;
          setStatus("Checking for existing workspace…", false);
          submitBtn.disabled = true;
          const res = await establishSession(existing);
          if (res.ok) {
            setStatus("Resuming your workspace…", false);
            window.location.reload();
            return;
          }
          if (res.status === 404) {
            setStatus("Your previous workspace expired. Register again to start a fresh 3-day workspace.", false);
          } else {
            setStatus("", false);
          }
        } catch {
          setStatus("", false);
        } finally {
          submitBtn.disabled = false;
        }
      }

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!consentInput.checked) {
          setStatus("Please accept the 3-day alpha workspace notice.", true);
          return;
        }
        submitBtn.disabled = true;
        setStatus("Provisioning your isolated workspace (~4s)…", false);
        try {
          const record = await getOrCreateKeyRecord();
          const regRes = await fetch("/provision/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: emailInput.value.trim(),
              publicKeyJwk: record.publicKeyJwk,
              alphaConsent: true,
            }),
          });
          if (!regRes.ok) {
            const errBody = await regRes.json().catch(() => ({}));
            if (regRes.status === 503) {
              setStatus("The alpha demo is currently at capacity. Please try again later.", true);
            } else {
              setStatus(errBody.error || "Registration failed.", true);
            }
            submitBtn.disabled = false;
            return;
          }

          setStatus("Signing in to workspace…", false);
          const sess = await establishSession(record);
          if (!sess.ok) {
            setStatus("Failed to establish workspace session. Please retry.", true);
            submitBtn.disabled = false;
            return;
          }
          window.location.reload();
        } catch (err) {
          setStatus(err && err.message ? err.message : "Unexpected error.", true);
          submitBtn.disabled = false;
        }
      });

      void tryAutoResume();
    })();
  </script>
</body>
</html>`;
}

/**
 * Clean dark-theme waking interstitial shown on authenticated HTML navigation
 * while a sleeping sandbox is resuming.
 */
export function renderWakingHtml(opts: LandingOptions = {}): string {
  const domain = escapeHtml(opts.brandDomain ?? "agentixverse.tech");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Waking Workspace — Agentix</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0d12;
      --card: #131722;
      --border: #242b3d;
      --fg: #eef2ff;
      --muted: #94a3b8;
      --accent: #6366f1;
      --danger: #f87171;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--bg);
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 400px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 28px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
    }
    .spinner {
      width: 36px;
      height: 36px;
      margin: 0 auto 18px;
      border-radius: 50%;
      border: 3px solid var(--border);
      border-top-color: var(--accent);
      animation: spin 0.9s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    p { margin: 0; color: var(--muted); font-size: 14px; line-height: 1.5; }
    .err { color: var(--danger); margin-top: 12px; font-size: 13px; }
  </style>
</head>
<body>
  <main class="card">
    <div class="spinner" aria-hidden="true"></div>
    <h1>Waking your workspace…</h1>
    <p id="msg">Restoring your isolated ${domain} workspace from snapshot.</p>
    <p id="err" class="err" role="alert"></p>
  </main>
  <script>
    (async function wake() {
      const errEl = document.getElementById("err");
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const res = await fetch("/provision/wake", { method: "POST" });
          if (res.ok) {
            window.location.reload();
            return;
          }
          if (res.status === 401) {
            window.location.reload();
            return;
          }
          if (res.status !== 503) {
            errEl.textContent = "Could not wake workspace (HTTP " + res.status + "). Retrying…";
          }
        } catch {
          errEl.textContent = "Network error while waking workspace. Retrying…";
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      errEl.textContent = "Workspace took too long to wake. Please refresh the page.";
    })();
  </script>
</body>
</html>`;
}
