import {
  prepareChat,
  prepareChatSelection,
  chatInclusionSummary,
} from "../../lexidraw/src/lib/generation/chat";
import { BYOK_TEXT_MODEL } from "../../lexidraw/src/lib/byok/text-model";
export function nativeChatRequest(json: string) {
  const request = prepareChat(JSON.parse(json));
  return {
    ...BYOK_TEXT_MODEL,
    messages: [
      { role: "system", content: request.system },
      ...request.messages,
    ],
    max_tokens: request.maxOutputTokens,
    stream: true,
  };
}
export function nativeLocalChatRequest(json: string) {
  const request = prepareChat(JSON.parse(json));
  return {
    system: request.system,
    prompt: request.messages
      .map((message) => `${message.role}: ${message.content}`)
      .join("\n\n"),
    maximumResponseTokens: request.maxOutputTokens,
  };
}

export function nativeChatSelection(source: string, selection: string) {
  // NativeCredentialGuard checks the full source before crossing this credential-free bridge.
  const result = prepareChatSelection(
    JSON.parse(source),
    JSON.parse(selection),
    () => {},
  );
  return result.kind === "ready"
    ? { ...result, summary: chatInclusionSummary(result.inclusion) }
    : result;
}
