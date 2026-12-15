"use client";

import { useEffect } from "react";
import { listenForOpenAiConsent } from "@/lib/openai-ads";

/** OpenAI ads pixel. Loads only after “Accept all”, same as Google Tag Manager. */
export default function OpenAIPixel() {
  useEffect(() => listenForOpenAiConsent(), []);
  return null;
}
