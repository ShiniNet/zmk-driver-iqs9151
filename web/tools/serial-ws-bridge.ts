import http from "node:http";
import { SerialPort } from "serialport";
import { WebSocketServer, type WebSocket } from "ws";

export interface PortCandidate {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  vendorId?: string;
  productId?: string;
  friendlyName?: string;
  score: number;
  hint?: string;
}

const KNOWN_VIDS: Record<string, { score: number; hint: string }> = {
  "2886": { score: 100, hint: "Seeed Studio (XIAO BLE / LaLaPadGen2)" },
  "1d50": { score: 90, hint: "OpenMoko / ZMK default VID" },
  "1915": { score: 70, hint: "Nordic Semiconductor" },
  "239a": { score: 60, hint: "Adafruit nRF52" },
};

export async function listSerialCandidates(): Promise<PortCandidate[]> {
  const ports = await SerialPort.list();
  return ports
    .map((p) => {
      const vid = p.vendorId?.toLowerCase();
      const pid = p.productId?.toLowerCase();
      let score = 0;
      let hint: string | undefined;

      if (vid && KNOWN_VIDS[vid]) {
        score += KNOWN_VIDS[vid].score;
        hint = KNOWN_VIDS[vid].hint;
      }
      const combined = `${p.manufacturer ?? ""} ${(p as { friendlyName?: string }).friendlyName ?? ""} ${p.pnpId ?? ""}`.toLowerCase();
      if (combined.includes("zmk") || combined.includes("lalapad")) {
        score += 50;
        hint = hint ? `${hint} / ZMK` : "ZMK device";
      } else if (combined.includes("xiao") || combined.includes("seeed")) {
        score += 40;
      } else if (combined.includes("usb serial")) {
        score += 10;
      }

      return {
        path: p.path,
        manufacturer: p.manufacturer,
        serialNumber: p.serialNumber,
        vendorId: vid,
        productId: pid,
        friendlyName: (p as { friendlyName?: string }).friendlyName,
        score,
        hint,
      };
    })
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

export async function resolveAutoSerialPort(): Promise<PortCandidate> {
  const candidates = await listSerialCandidates();
  if (candidates.length === 0) {
    throw new Error("No serial ports found. Check USB connection to your keyboard.");
  }
  const best = candidates[0];
  if (best.score === 0 && candidates.length > 1) {
    throw new Error(
      `Multiple serial ports found (${candidates.map((c) => c.path).join(", ")}), none matched known ZMK/XIAO VIDs. Specify --port <COMx> explicitly.`,
    );
  }
  return best;
}

export interface BridgeServerOptions {
  portPath: string;
  baudRate?: number;
  host?: string;
  wsPort?: number;
  quiet?: boolean;
}

export interface BridgeStats {
  ok: boolean;
  port: string;
  baudRate: number;
  serialOpen: boolean;
  connectedClients: number;
  txBytes: number;
  rxBytes: number;
  startedAt: string;
  lastActivityAt: string | null;
  wsUrl: string;
}

export async function startSerialWsBridge(options: BridgeServerOptions): Promise<{
  wsUrl: string;
  healthUrl: string;
  getStats: () => BridgeStats;
  stop: () => Promise<void>;
}> {
  const host = options.host ?? "127.0.0.1";
  const wsPort = options.wsPort ?? 8765;
  const baudRate = options.baudRate ?? 12500;
  const log = (...args: unknown[]) => {
    if (!options.quiet) console.error("[serial-ws-bridge]", ...args);
  };

  const serial = new SerialPort({
    path: options.portPath,
    baudRate,
    autoOpen: false,
  });

  await new Promise<void>((resolve, reject) => {
    serial.open((err) => {
      if (err) {
        reject(
          new Error(
            `Failed to open ${options.portPath}: ${err.message}. Ensure DYA Studio / ZMK Studio / other serial apps are closed.`,
          ),
        );
      } else {
        resolve();
      }
    });
  });

  let activeClient: WebSocket | null = null;
  let txBytes = 0;
  let rxBytes = 0;
  let lastActivityAt: string | null = null;
  const startedAt = new Date().toISOString();

  const httpServer = http.createServer((req, res) => {
    if (req.url === "/health") {
      const body = JSON.stringify(getStats(), null, 2);
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Use WebSocket on this port or GET /health\n");
  });

  const wss = new WebSocketServer({ server: httpServer });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(wsPort, host, () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : wsPort;
  const wsUrl = `ws://${host}:${actualPort}`;
  const healthUrl = `http://${host}:${actualPort}/health`;

  const getStats = (): BridgeStats => ({
    ok: serial.isOpen,
    port: options.portPath,
    baudRate,
    serialOpen: serial.isOpen,
    connectedClients: activeClient && activeClient.readyState === 1 ? 1 : 0,
    txBytes,
    rxBytes,
    startedAt,
    lastActivityAt,
    wsUrl,
  });

  serial.on("data", (chunk: Buffer) => {
    rxBytes += chunk.length;
    lastActivityAt = new Date().toISOString();
    if (activeClient && activeClient.readyState === 1) {
      activeClient.send(chunk);
    }
  });

  serial.on("error", (err) => {
    log("Serial error:", err.message);
  });

  serial.on("close", () => {
    log(`Serial port ${options.portPath} closed.`);
    if (activeClient) {
      try {
        activeClient.close(1011, "Serial port closed");
      } catch {
        // Ignore
      }
      activeClient = null;
    }
  });

  wss.on("connection", (ws) => {
    if (activeClient && activeClient !== ws) {
      log("Replacing previous WebSocket client with new session.");
      try {
        activeClient.close(1000, "Replaced by newer client");
      } catch {
        // Ignore
      }
    }
    activeClient = ws;
    log("WebSocket client connected.");

    ws.on("message", (data) => {
      if (!serial.isOpen) return;
      const buf = Buffer.isBuffer(data)
        ? data
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Buffer.concat(data as Buffer[]);
      txBytes += buf.length;
      lastActivityAt = new Date().toISOString();
      serial.write(buf, (err) => {
        if (err) {
          log("Serial write error:", err.message);
        }
      });
    });

    ws.on("close", () => {
      if (activeClient === ws) {
        activeClient = null;
        log("WebSocket client disconnected (serial port kept open for next session).");
      }
    });
  });

  log(`Listening on ${wsUrl} <-> ${options.portPath} (baudRate=${baudRate})`);
  log(`Health endpoint: ${healthUrl}`);
  log(`Open Web UI with: http://127.0.0.1:5173/?wsBridge=${encodeURIComponent(wsUrl)}`);

  const stop = async (): Promise<void> => {
    if (activeClient) {
      try {
        activeClient.terminate();
      } catch {
        // Ignore
      }
      activeClient = null;
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (serial.isOpen) {
      await new Promise<void>((resolve) => serial.close(() => resolve()));
    }
  };

  return { wsUrl, healthUrl, getStats, stop };
}

function parseCliArgs(argv: string[]) {
  const args = {
    list: false,
    json: false,
    auto: false,
    port: "" as string,
    baudRate: 12500,
    host: "127.0.0.1",
    wsPort: 8765,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list" || a === "-l") args.list = true;
    else if (a === "--json") args.json = true;
    else if (a === "--auto") args.auto = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--port" || a === "-p") args.port = argv[++i] ?? "";
    else if (a === "--baud") args.baudRate = Number(argv[++i] ?? 12500);
    else if (a === "--host") args.host = argv[++i] ?? "127.0.0.1";
    else if (a === "--ws-port") args.wsPort = Number(argv[++i] ?? 8765);
  }
  return args;
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() || "");

if (isMain) {
  (async () => {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.help) {
      console.log(`Usage:
  tsx tools/serial-ws-bridge.ts --list [--json]
  tsx tools/serial-ws-bridge.ts --auto [--ws-port 8765] [--baud 12500]
  tsx tools/serial-ws-bridge.ts --port COM5 [--ws-port 8765] [--baud 12500]
`);
      process.exit(0);
    }

    if (args.list) {
      const ports = await listSerialCandidates();
      if (args.json) {
        console.log(JSON.stringify(ports, null, 2));
      } else if (ports.length === 0) {
        console.log("No serial ports found.");
      } else {
        for (const p of ports) {
          const vidPid = p.vendorId ? `${p.vendorId}:${p.productId ?? "????"}` : "n/a";
          const mark = p.score >= 60 ? "*" : " ";
          console.log(
            `${mark} ${p.path.padEnd(8)} [${vidPid}] ${p.friendlyName || p.manufacturer || ""}${p.hint ? ` (${p.hint})` : ""}`,
          );
        }
      }
      process.exit(0);
    }

    let portPath = args.port;
    if (!portPath) {
      const candidate = await resolveAutoSerialPort();
      portPath = candidate.path;
      console.error(
        `[serial-ws-bridge] Auto-selected ${candidate.path}${candidate.hint ? ` (${candidate.hint})` : ""}`,
      );
    }

    const bridge = await startSerialWsBridge({
      portPath,
      baudRate: args.baudRate,
      host: args.host,
      wsPort: args.wsPort,
    });

    const shutdown = async () => {
      console.error("\n[serial-ws-bridge] Shutting down...");
      await bridge.stop();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
  })().catch((err) => {
    console.error("[serial-ws-bridge] Error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
