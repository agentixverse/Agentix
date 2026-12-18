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

const AGENTIX_CREST_SVG = `<svg viewBox="0 0 500 550" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path d="M109.5 223.814L0 241.316C11.8907 167.657 25.4506 96.1188 64.8335 30.97C163.298 184.981 238.27 363.53 232.849 549.227C176.292 474.77 120.825 400.339 64.2955 325.923C49.7977 315.87 103.623 243.52 109.5 223.814Z" fill="currentColor"/>
  <path d="M389.29 223.814C404.85 254.109 421.017 282.945 437.253 312.799C439.378 316.683 439.364 319.313 436.55 323.031C379.193 397.847 324.098 475.141 265.886 549.227C261.982 364.563 334.858 183.59 434.963 31.4519C472.801 95.7469 487.672 167.203 499.273 241.234L389.29 223.814Z" fill="currentColor"/>
  <path d="M249.401 324.601C218.585 237.199 180.43 154.795 141.116 71.125L216.626 92.3318C217.178 91.7121 217.729 91.0787 218.295 90.459L134.66 0.0686035C210.977 7.5185 287.84 7.5185 364.157 0.0686035L281.239 90.2662L282.701 92.3731L358.17 71.2076C318.759 154.658 280.232 237.006 249.401 324.601Z" fill="currentColor"/>
</svg>`;

/**
 * Self-contained single-origin onboarding & automatic resume page:
 * the real Agentix Home page sits behind a frosted glass veil with a centered
 * CapyFlows-style 3-step setup modal floating over it.
 */
export function renderLandingHtml(opts: LandingOptions = {}): string {
  const domain = escapeHtml(opts.brandDomain ?? "agentixverse.tech");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Setup Agentix — Tradespace</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;1,9..40,400&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <style>
    :root {
      color-scheme: light;
      --agx-canvas: #e5e2e2;
      --agx-surface-soft: rgba(255, 255, 255, 0.52);
      --agx-ink: #191718;
      --agx-ink-2: #4e494b;
      --agx-ink-3: #7d7779;
      --agx-ink-inverse: #fbfafa;
      --agx-hairline: rgba(25, 23, 24, 0.085);
      --agx-hairline-strong: rgba(25, 23, 24, 0.15);
      --agx-positive: #1d7a58;
      --agx-positive-soft: rgba(29, 122, 88, 0.12);
      --agx-negative: #bc362f;
      --agx-warning: #844c0d;
      --agx-warning-bg: rgba(196, 124, 34, 0.09);
      --agx-warning-border: rgba(164, 97, 19, 0.2);
      --agx-ease: cubic-bezier(0.2, 0, 0, 1);
      --agx-font-sans: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --agx-font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    * { box-sizing: border-box; }

    html, body {
      margin: 0;
      min-height: 100%;
      background-color: var(--agx-canvas);
      color: var(--agx-ink);
      font-family: var(--agx-font-sans);
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    /* Full-bleed live Home backdrop behind refined luminous frosted veil */
    .bg-layer {
      position: fixed;
      inset: 0;
      z-index: 0;
      overflow: hidden;
      background: var(--agx-canvas);
    }

    .bg-image {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center top;
      transform: scale(1.01);
      opacity: 0.98;
    }

    .bg-glass {
      position: absolute;
      inset: 0;
      background:
        radial-gradient(ellipse 75% 65% at 50% 44%, rgba(255, 255, 255, 0.14) 0%, rgba(229, 226, 226, 0.42) 100%),
        linear-gradient(180deg, rgba(255, 255, 255, 0.14) 0%, rgba(25, 23, 24, 0.06) 100%);
      backdrop-filter: blur(3px) saturate(112%);
      -webkit-backdrop-filter: blur(3px) saturate(112%);
    }

    /* Centered modal stage */
    .stage {
      position: relative;
      z-index: 1;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 32px 20px;
    }

    /* Specular liquid-frosted glass modal */
    .card {
      position: relative;
      width: 100%;
      max-width: 960px;
      background:
        linear-gradient(
          155deg,
          rgba(255, 255, 255, 0.72) 0%,
          rgba(249, 247, 246, 0.56) 48%,
          rgba(255, 255, 255, 0.68) 100%
        );
      backdrop-filter: blur(32px) saturate(185%) brightness(1.04);
      -webkit-backdrop-filter: blur(32px) saturate(185%) brightness(1.04);
      border: 1px solid rgba(255, 255, 255, 0.78);
      border-radius: 28px;
      padding: 36px 40px;
      box-shadow:
        inset 0 1.5px 0 0 rgba(255, 255, 255, 0.96),
        inset 0 -1px 0 0 rgba(25, 23, 24, 0.05),
        inset 1px 0 0 0 rgba(255, 255, 255, 0.58),
        0 0 0 1px rgba(25, 23, 24, 0.065),
        0 20px 46px -14px rgba(25, 23, 24, 0.16),
        0 46px 100px -28px rgba(25, 23, 24, 0.22);
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.06fr);
      gap: 44px;
      align-items: center;
      overflow: hidden;
    }

    .card::before {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      pointer-events: none;
      background:
        radial-gradient(ellipse 68% 42% at 22% 0%, rgba(255, 255, 255, 0.62) 0%, rgba(255, 255, 255, 0) 70%),
        linear-gradient(125deg, rgba(255, 255, 255, 0.24) 0%, rgba(255, 255, 255, 0) 38%, rgba(255, 255, 255, 0.14) 100%);
    }

    .card > * {
      position: relative;
      z-index: 1;
    }

    /* Left stepper column */
    .stepper-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 24px;
    }

    .brand-title {
      display: inline-flex;
      align-items: center;
      gap: 10px;
    }

    .brand-title svg {
      width: 22px;
      height: 24px;
      color: var(--agx-ink);
      display: block;
      flex-shrink: 0;
    }

    .stepper-title {
      margin: 0;
      font-size: 20px;
      font-weight: 500;
      letter-spacing: -0.025em;
      color: var(--agx-ink);
    }

    .stepper-count {
      font-size: 13px;
      color: var(--agx-ink-3);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .steps {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
    }

    .step-item {
      display: flex;
      flex-direction: column;
    }

    .step-head {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .step-badge {
      width: 38px;
      height: 38px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      font-size: 13.5px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      background: rgba(255, 255, 255, 0.66);
      color: var(--agx-ink-3);
      border: 1px solid rgba(25, 23, 24, 0.08);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 1px 2px rgba(25, 23, 24, 0.04);
      transition: background 200ms var(--agx-ease), color 200ms var(--agx-ease), box-shadow 200ms var(--agx-ease);
    }

    .step-item[data-state="active"] .step-badge {
      background: linear-gradient(180deg, #272425 0%, #151314 100%);
      color: var(--agx-ink-inverse);
      border-color: rgba(25, 23, 24, 0.9);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 4px 12px -2px rgba(25, 23, 24, 0.3);
    }

    .step-item[data-state="done"] .step-badge {
      background: var(--agx-positive-soft);
      color: var(--agx-positive);
      border-color: rgba(29, 122, 88, 0.22);
    }

    .step-meta {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .step-label {
      font-size: 14.5px;
      font-weight: 500;
      letter-spacing: -0.01em;
      color: var(--agx-ink);
      line-height: 1.3;
    }

    .step-item[data-state="upcoming"] .step-label {
      color: var(--agx-ink-2);
    }

    .step-desc {
      font-size: 13px;
      color: var(--agx-ink-3);
      line-height: 1.4;
      margin-top: 2px;
    }

    .step-body-row {
      display: flex;
      min-height: 18px;
    }

    .step-rail {
      width: 38px;
      flex-shrink: 0;
      display: flex;
      justify-content: center;
      padding: 6px 0;
    }

    .step-rail-line {
      width: 1.5px;
      height: 100%;
      min-height: 14px;
      background: var(--agx-hairline);
      border-radius: 1px;
      transition: background 200ms var(--agx-ease);
    }

    .step-item[data-state="active"] .step-rail-line,
    .step-item[data-state="done"] .step-rail-line {
      background: var(--agx-ink);
    }

    .step-item:last-child .step-rail-line {
      display: none;
    }

    .step-content {
      flex: 1;
      min-width: 0;
      padding: 14px 0 18px 14px;
    }

    .step-content[hidden] {
      display: none;
    }

    /* Form controls inside Step 1 */
    .field-label {
      display: block;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--agx-ink-2);
      margin-bottom: 6px;
    }

    .input {
      width: 100%;
      height: 41px;
      padding: 0 13px;
      border-radius: 11px;
      border: 1px solid rgba(25, 23, 24, 0.13);
      background: rgba(255, 255, 255, 0.72);
      color: var(--agx-ink);
      font-family: var(--agx-font-sans);
      font-size: 14px;
      outline: none;
      box-shadow: inset 0 1px 2px rgba(25, 23, 24, 0.04), 0 1px 0 rgba(255, 255, 255, 0.8);
      transition: border-color 150ms var(--agx-ease), background 150ms var(--agx-ease), box-shadow 150ms var(--agx-ease);
    }

    .input::placeholder {
      color: var(--agx-ink-3);
    }

    .input:focus {
      background: rgba(255, 255, 255, 0.94);
      border-color: var(--agx-ink);
      box-shadow: 0 0 0 3px rgba(25, 23, 24, 0.08);
    }

    .notice {
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 11px;
      background: var(--agx-warning-bg);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      border: 1px solid var(--agx-warning-border);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45);
      color: var(--agx-warning);
      font-size: 12.5px;
      line-height: 1.45;
    }

    .notice strong {
      font-weight: 600;
    }

    .consent {
      margin-top: 12px;
      display: flex;
      align-items: flex-start;
      gap: 9px;
      font-size: 12.5px;
      line-height: 1.4;
      color: var(--agx-ink-2);
      cursor: pointer;
      user-select: none;
    }

    .consent input {
      margin-top: 2px;
      accent-color: var(--agx-ink);
      width: 14px;
      height: 14px;
      cursor: pointer;
      flex-shrink: 0;
    }

    .primary-btn {
      margin-top: 16px;
      width: 100%;
      height: 43px;
      border: 1px solid rgba(25, 23, 24, 0.92);
      border-radius: 12px;
      background: linear-gradient(180deg, #272425 0%, #151314 100%);
      color: var(--agx-ink-inverse);
      font-family: var(--agx-font-sans);
      font-size: 13.5px;
      font-weight: 500;
      letter-spacing: -0.01em;
      cursor: pointer;
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.18),
        0 8px 20px -8px rgba(25, 23, 24, 0.42);
      transition: transform 140ms var(--agx-ease), opacity 160ms var(--agx-ease), box-shadow 160ms var(--agx-ease);
    }

    .primary-btn:hover:not(:disabled) {
      opacity: 0.94;
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.22),
        0 12px 24px -8px rgba(25, 23, 24, 0.48);
    }
    .primary-btn:active:not(:disabled) { transform: scale(0.985); }
    .primary-btn:disabled { opacity: 0.48; cursor: not-allowed; }

    .status {
      margin-top: 10px;
      font-size: 12.5px;
      line-height: 1.4;
      color: var(--agx-ink-2);
      min-height: 18px;
    }

    .status.error {
      color: var(--agx-negative);
    }

    /* Step 2 progress list */
    .provision-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px 14px;
      border-radius: 12px;
      background: var(--agx-surface-soft);
      border: 1px solid var(--agx-hairline);
    }

    .provision-row {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 12.5px;
      color: var(--agx-ink-3);
      transition: color 180ms var(--agx-ease);
    }

    .provision-row[data-status="active"] {
      color: var(--agx-ink);
      font-weight: 500;
    }

    .provision-row[data-status="done"] {
      color: var(--agx-positive);
    }

    .provision-dot {
      width: 14px;
      height: 14px;
      border-radius: 999px;
      border: 1.5px solid var(--agx-hairline-strong);
      flex-shrink: 0;
      position: relative;
    }

    .provision-row[data-status="active"] .provision-dot {
      border-color: var(--agx-hairline);
      border-top-color: var(--agx-ink);
      animation: spin 0.8s linear infinite;
    }

    .provision-row[data-status="done"] .provision-dot {
      border-color: var(--agx-positive);
      background: var(--agx-positive);
    }

    .provision-row[data-status="done"] .provision-dot::after {
      content: "";
      position: absolute;
      left: 3.5px;
      top: 1.5px;
      width: 3.5px;
      height: 6.5px;
      border: solid #fff;
      border-width: 0 1.5px 1.5px 0;
      transform: rotate(45deg);
    }

    @keyframes spin { to { transform: rotate(360deg); } }

    /* Step 3 complete box */
    .complete-box {
      padding: 16px;
      border-radius: 14px;
      background: var(--agx-positive-soft);
      border: 1px solid rgba(29, 122, 88, 0.2);
    }

    .complete-title {
      margin: 0;
      font-size: 14.5px;
      font-weight: 600;
      color: var(--agx-positive);
    }

    .complete-sub {
      margin: 4px 0 0;
      font-size: 12.5px;
      color: var(--agx-ink-2);
    }

    /* Right column: Framed real Agentix Home screenshot */
    .preview-col {
      display: flex;
      flex-direction: column;
      align-items: center;
    }

    .tablet-bezel {
      width: 100%;
      background: linear-gradient(155deg, #2a2728 0%, #151314 55%, #1e1c1d 100%);
      border-radius: 24px;
      padding: 9px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.24),
        0 1px 3px rgba(25, 23, 24, 0.14),
        0 26px 54px -20px rgba(25, 23, 24, 0.36);
    }

    .tablet-screen {
      background: var(--agx-canvas);
      border-radius: 15px;
      overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.1);
      aspect-ratio: 1280 / 840;
    }

    .tablet-screen img {
      width: 100%;
      height: 100%;
      display: block;
      object-fit: cover;
      object-position: center top;
    }

    .preview-caption {
      margin: 12px 0 0;
      font-size: 12px;
      color: var(--agx-ink-3);
      text-align: center;
    }

    .preview-caption strong {
      color: var(--agx-ink-2);
      font-weight: 500;
    }

    .mobile-progress {
      display: none;
    }

    .mobile-footer {
      display: none;
    }

    @media (max-width: 840px) {
      .card {
        grid-template-columns: 1fr;
        padding: 28px 24px;
        gap: 28px;
      }
      .preview-col { order: 2; }
    }

    /* Mobile-first floating frosted-glass bottom sheet */
    @media (max-width: 768px) {
      .bg-image {
        object-position: center top;
        transform: none;
      }

      .bg-glass {
        background:
          linear-gradient(
            180deg,
            rgba(229, 226, 226, 0.14) 0%,
            rgba(229, 226, 226, 0.34) 36%,
            rgba(25, 23, 24, 0.14) 100%
          );
        backdrop-filter: blur(2px) saturate(110%);
        -webkit-backdrop-filter: blur(2px) saturate(110%);
      }

      .stage {
        min-height: 100dvh;
        align-items: flex-end;
        padding: 132px 10px calc(12px + env(safe-area-inset-bottom, 0px));
      }

      .card {
        max-width: 440px;
        border-radius: 26px;
        padding: 22px 20px 22px;
        gap: 0;
        background:
          linear-gradient(
            165deg,
            rgba(255, 255, 255, 0.84) 0%,
            rgba(249, 247, 246, 0.72) 55%,
            rgba(255, 255, 255, 0.82) 100%
          );
        backdrop-filter: blur(34px) saturate(190%) brightness(1.04);
        -webkit-backdrop-filter: blur(34px) saturate(190%) brightness(1.04);
        box-shadow:
          inset 0 1.5px 0 0 rgba(255, 255, 255, 0.98),
          0 0 0 1px rgba(25, 23, 24, 0.07),
          0 18px 44px -10px rgba(25, 23, 24, 0.28);
      }

      .stepper-header {
        margin-bottom: 14px;
      }

      .stepper-title {
        font-size: 19px;
      }

      .stepper-count {
        font-size: 12px;
        padding: 3px 9px;
        border-radius: 999px;
        background: rgba(25, 23, 24, 0.055);
        color: var(--agx-ink-2);
      }

      /* Sleek 3-segment mobile progress strip */
      .mobile-progress {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
        margin-bottom: 18px;
      }

      .m-seg {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }

      .m-seg-bar {
        height: 3px;
        border-radius: 999px;
        background: rgba(25, 23, 24, 0.1);
        transition: background 220ms var(--agx-ease);
      }

      .m-seg[data-state="active"] .m-seg-bar {
        background: var(--agx-ink);
      }

      .m-seg[data-state="done"] .m-seg-bar {
        background: var(--agx-positive);
      }

      .m-seg-label {
        font-size: 11px;
        font-weight: 500;
        color: var(--agx-ink-3);
        letter-spacing: -0.005em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .m-seg[data-state="active"] .m-seg-label {
        color: var(--agx-ink);
      }

      .m-seg[data-state="done"] .m-seg-label {
        color: var(--agx-positive);
      }

      /* On mobile, focus solely on the active step at 100% width */
      .step-item[data-state="upcoming"],
      .step-item[data-state="done"] {
        display: none;
      }

      .step-badge {
        display: none;
      }

      .step-head {
        gap: 0;
      }

      .step-label {
        font-size: 16px;
        letter-spacing: -0.02em;
      }

      .step-desc {
        font-size: 13px;
        margin-top: 3px;
      }

      .step-rail {
        display: none;
      }

      .step-content {
        padding: 16px 0 0;
      }

      .field-label {
        font-size: 13px;
        margin-bottom: 7px;
      }

      .input {
        height: 46px;
        font-size: 16px;
        padding: 0 14px;
        border-radius: 12px;
      }

      .notice {
        margin-top: 12px;
        padding: 11px 13px;
        font-size: 12.5px;
        border-radius: 12px;
      }

      .consent {
        margin-top: 10px;
        padding: 6px 0;
        gap: 11px;
        font-size: 13px;
        align-items: center;
      }

      .consent input {
        margin-top: 0;
        width: 18px;
        height: 18px;
      }

      .primary-btn {
        margin-top: 14px;
        height: 48px;
        font-size: 15px;
        border-radius: 14px;
      }

      .preview-col {
        display: none;
      }

      .mobile-footer {
        display: block;
        margin: 14px 0 0;
        padding-top: 12px;
        border-top: 1px solid var(--agx-hairline);
        font-size: 11.5px;
        color: var(--agx-ink-3);
        text-align: center;
      }

      .mobile-footer strong {
        color: var(--agx-ink-2);
        font-weight: 500;
      }
    }
  </style>
</head>
<body>
  <div class="bg-layer" aria-hidden="true">
    <picture>
      <source media="(max-width: 768px)" srcset="/agentix-preview-mobile.png" />
      <img class="bg-image" src="/agentix-preview.png" alt="" />
    </picture>
    <div class="bg-glass"></div>
  </div>

  <main class="stage">
    <section class="card" aria-label="Setup Agentix">
      <div>
        <div class="stepper-header">
          <div class="brand-title">
            ${AGENTIX_CREST_SVG}
            <h1 class="stepper-title">Setup Agentix</h1>
          </div>
          <span id="step-count" class="stepper-count">Step 1 of 3</span>
        </div>

        <div class="mobile-progress" aria-hidden="true">
          <div id="m-seg-1" class="m-seg" data-state="active">
            <div class="m-seg-bar"></div>
            <span class="m-seg-label">1. Tradespace</span>
          </div>
          <div id="m-seg-2" class="m-seg" data-state="upcoming">
            <div class="m-seg-bar"></div>
            <span class="m-seg-label">2. Sandbox</span>
          </div>
          <div id="m-seg-3" class="m-seg" data-state="upcoming">
            <div class="m-seg-bar"></div>
            <span class="m-seg-label">3. Ready</span>
          </div>
        </div>

        <nav aria-label="Setup Steps">
          <ol class="steps">
            <!-- Step 1 -->
            <li id="step-1" class="step-item" data-state="active">
              <div class="step-head">
                <div id="badge-1" class="step-badge">1</div>
                <div class="step-meta">
                  <span class="step-label">Create Tradespace</span>
                  <span class="step-desc">Launch your isolated tradespace on <strong>${domain}</strong></span>
                </div>
              </div>
              <div class="step-body-row">
                <div class="step-rail"><div class="step-rail-line"></div></div>
                <div id="content-1" class="step-content">
                  <form id="provision-form">
                    <label class="field-label" for="email">Email (for alpha updates &amp; notices)</label>
                    <input
                      id="email"
                      name="email"
                      class="input"
                      type="email"
                      required
                      autocomplete="email"
                      placeholder="you@example.com"
                    />

                    <div class="notice">
                      <strong>3-Day Paper Alpha:</strong> Tradespaces are isolated, paper-only, and guaranteed for 3 days before expiry. No real funds are deposited or traded.
                    </div>

                    <label class="consent">
                      <input id="consent" name="consent" type="checkbox" required />
                      <span>I understand my tradespace expires and is deleted after 3 days.</span>
                    </label>

                    <button id="submit-btn" class="primary-btn" type="submit">Launch Tradespace</button>
                    <div id="status" class="status" role="status" aria-live="polite"></div>
                  </form>
                </div>
              </div>
            </li>

            <!-- Step 2 -->
            <li id="step-2" class="step-item" data-state="upcoming">
              <div class="step-head">
                <div id="badge-2" class="step-badge">2</div>
                <div class="step-meta">
                  <span class="step-label">Provision Sandbox</span>
                  <span class="step-desc">Start your private tradespace runtime</span>
                </div>
              </div>
              <div class="step-body-row">
                <div class="step-rail"><div class="step-rail-line"></div></div>
                <div id="content-2" class="step-content" hidden>
                  <div class="provision-list">
                    <div id="prov-key" class="provision-row" data-status="pending">
                      <span class="provision-dot" aria-hidden="true"></span>
                      <span>Generating browser-bound ECDSA P-256 key</span>
                    </div>
                    <div id="prov-box" class="provision-row" data-status="pending">
                      <span class="provision-dot" aria-hidden="true"></span>
                      <span>Booting isolated sandbox &amp; workerd threads</span>
                    </div>
                    <div id="prov-sess" class="provision-row" data-status="pending">
                      <span class="provision-dot" aria-hidden="true"></span>
                      <span>Signing encrypted tradespace session</span>
                    </div>
                  </div>
                  <div id="status-2" class="status" role="status" aria-live="polite"></div>
                </div>
              </div>
            </li>

            <!-- Step 3 -->
            <li id="step-3" class="step-item" data-state="upcoming">
              <div class="step-head">
                <div id="badge-3" class="step-badge">3</div>
                <div class="step-meta">
                  <span class="step-label">Complete</span>
                  <span class="step-desc">Your Tradespace is ready</span>
                </div>
              </div>
              <div class="step-body-row">
                <div class="step-rail"><div class="step-rail-line"></div></div>
                <div id="content-3" class="step-content" hidden>
                  <div class="complete-box">
                    <p class="complete-title">Tradespace ready</p>
                    <p class="complete-sub">Opening your isolated Agentix Tradespace…</p>
                  </div>
                </div>
              </div>
            </li>
          </ol>
        </nav>

        <p class="mobile-footer"><strong>Sandboxed Threads</strong> · Paper Orbs</p>
      </div>

      <!-- Right Column: Real Agentix Home Screenshot -->
      <div class="preview-col">
        <div class="tablet-bezel">
          <div class="tablet-screen">
            <img src="/agentix-preview.png" alt="Agentix Tradespace Home" width="1280" height="840" />
          </div>
        </div>
        <p class="preview-caption"><strong>Sandboxed Threads</strong> · Paper Orbs</p>
      </div>
    </section>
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
      const status2El = document.getElementById("status-2");
      const stepCountEl = document.getElementById("step-count");

      const stepEls = [
        document.getElementById("step-1"),
        document.getElementById("step-2"),
        document.getElementById("step-3"),
      ];
      const badgeEls = [
        document.getElementById("badge-1"),
        document.getElementById("badge-2"),
        document.getElementById("badge-3"),
      ];
      const contentEls = [
        document.getElementById("content-1"),
        document.getElementById("content-2"),
        document.getElementById("content-3"),
      ];
      const mSegEls = [
        document.getElementById("m-seg-1"),
        document.getElementById("m-seg-2"),
        document.getElementById("m-seg-3"),
      ];
      const provKeyEl = document.getElementById("prov-key");
      const provBoxEl = document.getElementById("prov-box");
      const provSessEl = document.getElementById("prov-sess");

      function setStep(activeIdx) {
        stepCountEl.textContent = "Step " + (activeIdx + 1) + " of 3";
        for (let i = 0; i < 3; i++) {
          const state = i < activeIdx ? "done" : i === activeIdx ? "active" : "upcoming";
          stepEls[i].setAttribute("data-state", state);
          if (mSegEls[i]) mSegEls[i].setAttribute("data-state", state);
          badgeEls[i].textContent = state === "done" ? "✓" : String(i + 1);
          contentEls[i].hidden = i !== activeIdx;
        }
      }

      function setProv(el, state) {
        el.setAttribute("data-status", state);
      }

      function setStatus(msg, isError) {
        statusEl.textContent = msg;
        statusEl.className = isError ? "status error" : "status";
      }

      function setStatus2(msg, isError) {
        status2El.textContent = msg;
        status2El.className = isError ? "status error" : "status";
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
          setStep(1);
          setProv(provKeyEl, "done");
          setProv(provBoxEl, "done");
          setProv(provSessEl, "active");
          setStatus2("Checking for your existing tradespace…", false);
          submitBtn.disabled = true;
          const res = await establishSession(existing);
          if (res.ok) {
            setProv(provSessEl, "done");
            setStep(2);
            window.location.reload();
            return;
          }
          setStep(0);
          if (res.status === 404) {
            setStatus("Your previous tradespace expired. Register again to start a fresh 3-day tradespace.", false);
          } else {
            setStatus("", false);
          }
        } catch {
          setStep(0);
          setStatus("", false);
        } finally {
          submitBtn.disabled = false;
        }
      }

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!consentInput.checked) {
          setStatus("Please accept the 3-day alpha tradespace notice.", true);
          return;
        }
        submitBtn.disabled = true;
        setStatus("", false);
        setStep(1);
        setProv(provKeyEl, "active");
        setProv(provBoxEl, "pending");
        setProv(provSessEl, "pending");
        setStatus2("Provisioning your isolated tradespace (~4s)…", false);

        try {
          const record = await getOrCreateKeyRecord();
          setProv(provKeyEl, "done");
          setProv(provBoxEl, "active");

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
            setStep(0);
            if (regRes.status === 503) {
              setStatus("The alpha demo is currently at capacity. Please try again later.", true);
            } else {
              setStatus(errBody.error || "Registration failed.", true);
            }
            submitBtn.disabled = false;
            return;
          }

          setProv(provBoxEl, "done");
          setProv(provSessEl, "active");
          setStatus2("Signing in to your tradespace…", false);

          const sess = await establishSession(record);
          if (!sess.ok) {
            setStep(0);
            setStatus("Failed to establish tradespace session. Please retry.", true);
            submitBtn.disabled = false;
            return;
          }

          setProv(provSessEl, "done");
          setStep(2);
          setTimeout(() => window.location.reload(), 450);
        } catch (err) {
          setStep(0);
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
 * Clean light-theme waking interstitial shown on authenticated HTML navigation
 * while a sleeping sandbox is resuming from snapshot.
 */
export function renderWakingHtml(opts: LandingOptions = {}): string {
  const domain = escapeHtml(opts.brandDomain ?? "agentixverse.tech");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Waking Tradespace — Agentix</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600&display=swap" rel="stylesheet" />
  <style>
    :root {
      color-scheme: light;
      --agx-canvas: #e5e2e2;
      --agx-surface: rgba(255, 255, 255, 0.92);
      --agx-ink: #191718;
      --agx-ink-2: #5b5658;
      --agx-hairline: rgba(25, 23, 24, 0.09);
      --agx-negative: #bc362f;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--agx-canvas);
      color: var(--agx-ink);
      font-family: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .bg-layer {
      position: fixed;
      inset: 0;
      z-index: 0;
      overflow: hidden;
    }
    .bg-image {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center top;
      transform: scale(1.015);
      filter: blur(2.5px) saturate(1.04);
      opacity: 0.96;
    }
    .bg-glass {
      position: absolute;
      inset: 0;
      background: radial-gradient(ellipse 75% 65% at 50% 44%, rgba(255, 255, 255, 0.22) 0%, rgba(229, 226, 226, 0.52) 100%);
      backdrop-filter: blur(4px) saturate(118%);
      -webkit-backdrop-filter: blur(4px) saturate(118%);
    }
    .card {
      position: relative;
      z-index: 1;
      width: 100%;
      max-width: 400px;
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.78) 0%, rgba(249, 247, 246, 0.62) 50%, rgba(255, 255, 255, 0.72) 100%);
      backdrop-filter: blur(28px) saturate(175%) brightness(1.03);
      -webkit-backdrop-filter: blur(28px) saturate(175%) brightness(1.03);
      border: 1px solid rgba(255, 255, 255, 0.72);
      border-radius: 26px;
      padding: 32px 28px;
      text-align: center;
      box-shadow:
        inset 0 1.5px 0 0 rgba(255, 255, 255, 0.95),
        0 0 0 1px rgba(25, 23, 24, 0.06),
        0 20px 48px -16px rgba(25, 23, 24, 0.2),
        0 40px 84px -26px rgba(25, 23, 24, 0.22);
    }
    .crest {
      width: 26px;
      height: 28px;
      margin: 0 auto 18px;
      color: var(--agx-ink);
    }
    .spinner {
      width: 28px;
      height: 28px;
      margin: 0 auto 16px;
      border-radius: 50%;
      border: 2.5px solid var(--agx-hairline);
      border-top-color: var(--agx-ink);
      animation: spin 0.85s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    h1 { margin: 0 0 6px; font-size: 18px; font-weight: 500; letter-spacing: -0.02em; }
    p { margin: 0; color: var(--agx-ink-2); font-size: 13.5px; line-height: 1.5; }
    .err { color: var(--agx-negative); margin-top: 12px; font-size: 12.5px; }
  </style>
</head>
<body>
  <div class="bg-layer" aria-hidden="true">
    <picture>
      <source media="(max-width: 768px)" srcset="/agentix-preview-mobile.png" />
      <img class="bg-image" src="/agentix-preview.png" alt="" />
    </picture>
    <div class="bg-glass"></div>
  </div>
  <main class="card">
    <div class="crest">${AGENTIX_CREST_SVG}</div>
    <div class="spinner" aria-hidden="true"></div>
    <h1>Waking your Tradespace…</h1>
    <p id="msg">Starting your isolated ${domain} tradespace and restoring saved state.</p>
    <p id="err" class="err" role="alert"></p>
  </main>
  <script>
    (async function wake() {
      const errEl = document.getElementById("err");
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const res = await fetch("/provision/wake", { method: "POST" });
          if (res.ok || res.status === 401) {
            window.location.reload();
            return;
          }
          if (res.status !== 503) {
            errEl.textContent = "Could not wake tradespace (HTTP " + res.status + "). Retrying…";
          }
        } catch {
          errEl.textContent = "Network error while waking tradespace. Retrying…";
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      errEl.textContent = "Tradespace took too long to wake. Please refresh the page.";
    })();
  </script>
</body>
</html>`;
}
