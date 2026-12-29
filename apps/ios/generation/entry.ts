import {
  narrationTexts,
  speechRequest,
  audioFromPCM,
  validateWav,
} from "../../lexidraw/src/lib/narration/portable";
import {
  imageRequest,
  validatePng,
} from "../../lexidraw/src/lib/images/format";
import { prepareLocalContinuation, finishLocalContinuation } from "./local";
import { BYOK_TEXT_MODEL } from "../../lexidraw/src/lib/byok/text-model";
import { prepareAutocomplete } from "../../lexidraw/src/lib/generation/autocomplete";
import {
  fragmentAt,
  finishFragment,
} from "../../lexidraw/src/lib/generation/autocomplete-fragment";

// No network, credentials, file system, console or timers enter this runtime.
Object.assign(globalThis, {
  nativeImageRequest(prompt: string) {
    return JSON.stringify(imageRequest(prompt));
  },
  nativeImageResult(base64: string) {
    validatePng(base64);
    return JSON.stringify({
      mimeType: "image/png",
      width: 1024,
      height: 1024,
      base64,
    });
  },
  nativeAutocompleteRequest(title: string, before: string, after: string) {
    return JSON.stringify({
      ...prepareAutocomplete({
        title,
        before,
        after,
        config: {
          provider: "openrouter",
          modelId: BYOK_TEXT_MODEL.model,
          maxOutputTokens: 64,
        },
      }),
      reasoning: BYOK_TEXT_MODEL.reasoning,
    });
  },
  nativeLocalAutocompleteRequest(title: string, before: string, after: string) {
    return JSON.stringify(prepareLocalContinuation({ title, before, after }));
  },
  nativeLocalAutocompleteResult(before: string, output: string) {
    return finishLocalContinuation(before, output);
  },
  nativeAutocompleteResult(before: string, output: string) {
    return finishFragment(fragmentAt(before), output);
  },
});

Object.assign(globalThis, {
  nativeNarrationPlan(text: string) {
    return JSON.stringify(narrationTexts(text));
  },
  nativeNarrationRequest(text: string) {
    return JSON.stringify(speechRequest(text));
  },
  nativeNarrationPCM(base64: string) {
    const binary = atob(base64),
      bytes = Uint8Array.from(binary, (x) => x.charCodeAt(0));
    return JSON.stringify(audioFromPCM(bytes, () => {}));
  },
  nativeNarrationResult(base64: string) {
    return JSON.stringify({
      audio: base64,
      seconds: validateWav(base64).seconds,
    });
  },
});

import {
  deviceAgentStart,
  deviceAgentRequest,
  deviceAgentFence,
  deviceAgentOutput,
  deviceAgentImage,
  deviceAgentReceipt,
  deviceAgentRestore,
  AgentCheckpoint,
} from "../../lexidraw/src/lib/agent/device-core";
Object.assign(globalThis, {
  nativeAgentStart(
    account: string,
    document: string,
    id: string,
    now: number,
    prompt: string,
    source: string,
  ) {
    return JSON.stringify(
      deviceAgentStart(account, document, id, now, prompt, JSON.parse(source)),
    );
  },
  nativeAgentRequest(state: string) {
    return JSON.stringify(
      deviceAgentRequest(AgentCheckpoint.parse(JSON.parse(state))),
    );
  },
  nativeAgentFence(state: string, now: number) {
    return JSON.stringify(
      deviceAgentFence(AgentCheckpoint.parse(JSON.parse(state)), now),
    );
  },
  nativeAgentOutput(state: string, output: string) {
    return JSON.stringify(
      deviceAgentOutput(AgentCheckpoint.parse(JSON.parse(state)), output),
    );
  },
  nativeAgentImage(state: string, image: string) {
    return JSON.stringify(
      deviceAgentImage(
        AgentCheckpoint.parse(JSON.parse(state)),
        JSON.parse(image),
      ),
    );
  },
  nativeAgentReceipt(state: string, receipt: string) {
    return JSON.stringify(
      deviceAgentReceipt(
        AgentCheckpoint.parse(JSON.parse(state)),
        JSON.parse(receipt),
      ),
    );
  },
  nativeAgentRestore(state: string) {
    return JSON.stringify(deviceAgentRestore(JSON.parse(state)));
  },
});

import {
  nativeChatRequest,
  nativeLocalChatRequest,
  nativeChatSelection,
} from "./chat";
Object.assign(globalThis, {
  nativeChatSelection(source: string, selection: string) {
    return JSON.stringify(nativeChatSelection(source, selection));
  },
  nativeChatRequest(json: string) {
    return JSON.stringify(nativeChatRequest(json));
  },
  nativeLocalChatRequest(json: string) {
    return JSON.stringify(nativeLocalChatRequest(json));
  },
});
