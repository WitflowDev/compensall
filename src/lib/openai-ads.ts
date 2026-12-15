import { COOKIE_CONSENT_CHANGED_EVENT } from "@/lib/analytics";
import { hasAnalyticsConsent } from "@/lib/cookie-consent";

/** Public OpenAI Ads measurement pixel. Not a secret. */
export const OPENAI_PIXEL_ID = "WZR5FT565Ep8273NrwWqWj";

const PIXEL_SRC = "https://bzrcdn.openai.com/sdk/oaiq.min.js";
const CLICK_REF_KEY = "compensall.openai.oppref";
const PENDING_REGISTRATION_KEY = "compensall.openai.registration";

type OaiqArgs = unknown[];

type Oaiq = {
  (...args: OaiqArgs): void;
  q: OaiqArgs[];
};

declare global {
  interface Window {
    oaiq?: Oaiq;
  }
}

function queue(): Oaiq {
  const current = window.oaiq;
  if (current) {
    return current;
  }

  const queued = ((...args: OaiqArgs) => {
    queued.q.push(args);
  }) as Oaiq;
  queued.q = [];
  window.oaiq = queued;
  return queued;
}

/** Keep the ChatGPT click id until the pixel is allowed to load. */
export function captureOpenAiClickRef(): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const value = new URLSearchParams(window.location.search).get("oppref")?.trim();
    if (value) {
      sessionStorage.setItem(CLICK_REF_KEY, value.slice(0, 512));
    }
  } catch {
    // sessionStorage can be blocked.
  }
}

function restoreOpenAiClickRef(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("oppref")) {
      return;
    }
    const stored = sessionStorage.getItem(CLICK_REF_KEY);
    if (!stored) {
      return;
    }
    params.set("oppref", stored);
    const search = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${search}${window.location.hash}`);
  } catch {
    // Ignore a blocked history or storage API.
  }
}

let started = false;

function flushPendingRegistration(): void {
  if (typeof window === "undefined" || !hasAnalyticsConsent()) {
    return;
  }

  let pending = false;
  try {
    pending = sessionStorage.getItem(PENDING_REGISTRATION_KEY) === "1";
  } catch {
    return;
  }
  if (!pending) {
    return;
  }

  startOpenAiPixel();
  window.oaiq?.("measure", "registration_completed", { type: "customer_action" });
  try {
    sessionStorage.removeItem(PENDING_REGISTRATION_KEY);
  } catch {
    // The event was still sent.
  }
}

/** Load the pixel after analytics consent. Safe to call more than once. */
export function startOpenAiPixel(): void {
  if (typeof window === "undefined" || started || !hasAnalyticsConsent()) {
    return;
  }

  captureOpenAiClickRef();
  restoreOpenAiClickRef();
  const oaiq = queue();
  oaiq("init", { pixelId: OPENAI_PIXEL_ID });

  if (!document.querySelector("script[data-openai-pixel]")) {
    const script = document.createElement("script");
    script.async = true;
    script.src = PIXEL_SRC;
    script.dataset.openaiPixel = "true";
    document.head.appendChild(script);
  }

  started = true;
}

/** Matches the OpenAI conversion event created for a submitted claim. */
export function trackOpenAiRegistrationCompleted(): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    sessionStorage.setItem(PENDING_REGISTRATION_KEY, "1");
  } catch {
    if (!hasAnalyticsConsent()) {
      return;
    }
  }

  flushPendingRegistration();
}

export function listenForOpenAiConsent(): () => void {
  const sync = () => {
    captureOpenAiClickRef();
    if (hasAnalyticsConsent()) {
      startOpenAiPixel();
    }
    flushPendingRegistration();
  };

  sync();
  window.addEventListener(COOKIE_CONSENT_CHANGED_EVENT, sync);
  return () => window.removeEventListener(COOKIE_CONSENT_CHANGED_EVENT, sync);
}
