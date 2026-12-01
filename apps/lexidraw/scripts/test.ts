import { Glob, spawn } from "bun";

const args = process.argv.slice(2);
if (args.length > 0) {
  const child = spawn([process.execPath, "test", ...args], {
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(await child.exited);
}

// Bun 1.3.0 shares module mocks across files. Start each file with a fresh
// module graph and use Node for tests that need Node's transport.
const glob = new Glob(
  "**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
);
const files = [...glob.scanSync({ onlyFiles: true })]
  .filter((file) => !file.split("/").includes("node_modules"))
  .sort();
if (files.length === 0) throw new Error("No Lexidraw test files found");

const remaining = files.values();
let failed = 0;
async function runFiles() {
  for (const file of remaining) {
    const command = file.endsWith(".node.test.mjs")
      ? ["node", "--test", `./${file}`]
      : [process.execPath, "test", "--dots", `./${file}`];
    const child = spawn(command, {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (status !== 0) {
      failed++;
      console.error(`\n${file} (exit ${status})\n${stdout}${stderr}`);
    }
  }
}

await Promise.all(Array.from({ length: 4 }, () => runFiles()));
console.log(`${files.length - failed} of ${files.length} test files passed`);
process.exitCode = failed > 0 ? 1 : 0;
