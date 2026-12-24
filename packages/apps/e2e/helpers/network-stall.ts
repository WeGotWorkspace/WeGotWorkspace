// Pause a Playwright browser's network the way a stalled Wi-Fi does: the
// network service process is stopped (SIGSTOP), so no UDP and no HTTP get
// through while the pages keep running. Shared by the stall specs.
import { execFileSync } from "node:child_process";

/** Every process under `pid`, the browser itself first. */
export function processTree(pid: number): number[] {
  const all = [pid];
  for (let index = 0; index < all.length; index += 1) {
    let out = "";
    try {
      out = execFileSync("pgrep", ["-P", String(all[index])], { encoding: "utf8" });
    } catch {
      continue;
    }
    for (const line of out.split("\n")) {
      const child = Number(line.trim());
      if (child > 0 && !all.includes(child)) all.push(child);
    }
  }
  return all;
}

/** The processes to pause: the network service only, or the whole browser. */
export function stallTargets(
  browserPid: number,
  mode: "network" | "browser" = "network",
): number[] {
  const all = processTree(browserPid);
  if (mode === "browser") return all;
  const network = all.filter((pid) => {
    try {
      const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
        encoding: "utf8",
      });
      return command.includes("--utility-sub-type=network.mojom.NetworkService");
    } catch {
      return false;
    }
  });
  if (network.length === 0) throw new Error("no network service process found");
  return network;
}

export function signal(pids: readonly number[], name: "SIGSTOP" | "SIGCONT"): void {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch {
      // A helper process that already exited.
    }
  }
}
