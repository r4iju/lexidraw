/// <reference lib="es2024.string" />
/// <reference path="./whatwg-url.d.ts" />
import { parseURL, serializeURL } from "whatwg-url/lib/url-state-machine.js";

// JavaScriptCore has no SharedArrayBuffer, which the Web IDL bindings
// require on load. The link editor only needs absolute URLs and their scheme.
class LinkURL {
  readonly protocol: string;
  readonly href: string;

  constructor(input: string) {
    const url = parseURL(input.toWellFormed());
    if (!url) throw new TypeError("Invalid URL");
    this.protocol = `${url.scheme}:`;
    this.href = serializeURL(url);
  }

  toString() {
    return this.href;
  }
}

if (typeof globalThis.URL === "undefined")
  Object.assign(globalThis, { URL: LinkURL });
