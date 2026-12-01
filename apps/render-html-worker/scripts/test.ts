import { spawn } from "bun";
import { existsSync } from "node:fs";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const command = [process.execPath, "test", "src", ...process.argv.slice(2)];
const options = { stdout: "inherit", stderr: "inherit" } as const;

if (process.platform !== "linux" || !existsSync("/.dockerenv")) {
  process.exit(await spawn(command, options).exited);
}

// Chrome needs writable XDG directories and cannot start its sandbox inside
// the project runner. Limit the alternate launcher to this fixture suite.
const directory = await mkdtemp(join(tmpdir(), "lexidraw-chrome-"));
try {
  const { default: puppeteer } = await import("puppeteer");
  const executable = await puppeteer.executablePath();
  const launcher = join(directory, "launch");
  await symlink(executable, join(directory, "chrome"));
  await writeFile(
    launcher,
    '#!/bin/sh\nexec "$(dirname "$0")/chrome" --no-sandbox "$@"\n',
    { mode: 0o700 },
  );
  process.exitCode = await spawn(command, {
    ...options,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: directory,
      XDG_CACHE_HOME: directory,
      PUPPETEER_EXECUTABLE_PATH: launcher,
    },
  }).exited;
} finally {
  await rm(directory, { recursive: true, force: true });
}
