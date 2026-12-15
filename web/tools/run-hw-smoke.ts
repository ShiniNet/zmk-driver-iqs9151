import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

const env: NodeJS.ProcessEnv = { ...process.env };
if (!env.HW_BRIDGE_URL && !env.HW_PORT) {
  env.HW_AUTO_BRIDGE = "1";
}

const cliPath = path.join(WEB_ROOT, "node_modules", "@playwright", "test", "cli.js");
const child = spawn(
  process.execPath,
  [cliPath, "test", "tests/e2e/hardware-smoke.spec.ts", ...process.argv.slice(2)],
  {
    cwd: WEB_ROOT,
    env,
    stdio: "inherit",
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 1);
  }
});
