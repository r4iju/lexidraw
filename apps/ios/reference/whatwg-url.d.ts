declare module "whatwg-url/lib/url-state-machine.js" {
  interface URLRecord {
    scheme: string;
  }
  export function parseURL(input: string): URLRecord | null;
  export function serializeURL(url: URLRecord): string;
}
