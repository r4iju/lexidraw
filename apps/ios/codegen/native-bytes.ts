import { basename } from "node:path";
import type { BunPlugin } from "bun";

// Bun selects the browser builds, which assume a full TextDecoder.
// JavaScriptCore needs the native JS fallbacks shipped alongside them.
export const nativeBytes: BunPlugin = {
  name: "native-bytes",
  setup(build) {
    build.onLoad(
      { filter: /@exodus\/bytes\/.*\.browser\.js$/ },
      ({ path }) => ({
        contents: `export * from "./${basename(path, ".browser.js")}.native.js";`,
        loader: "js",
      }),
    );
  },
};
