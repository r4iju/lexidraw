/**
 * The OpenRouter text model a person's own key pays for, on the web and on
 * iPhone. It reasons unless told not to, and reasoning counts against
 * `max_tokens`: a 64-token suggestion would come back empty.
 */
export const BYOK_TEXT_MODEL = {
  model: "openai/gpt-6-luna",
  reasoning: { effort: "none" },
} as const;
