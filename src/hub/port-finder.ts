import net from "node:net";

export interface PortCheckResult {
  available: boolean;
  reason?: string;
}

function tryBindPort(host: string, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (err) => {
      try {
        server.close();
      } catch {
        // ignore
      }
      reject(err);
    });
    server.listen({ port, host, exclusive: true }, () => {
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolve();
        }
      });
    });
  });
}

/**
 * Checks whether a TCP port is free on both 0.0.0.0 and 127.0.0.1.
 */
export async function checkPortAvailable(port: number): Promise<PortCheckResult> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return {
      available: false,
      reason: "Port must be an integer between 1024 and 65535",
    };
  }

  for (const host of ["0.0.0.0", "127.0.0.1"]) {
    try {
      await tryBindPort(host, port);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        available: false,
        reason: code ? `${code} (${host}:${port})` : msg,
      };
    }
  }

  return { available: true };
}

/**
 * Scans starting from preferredPort (default 4317) to find the first conflict-free TCP port.
 */
export async function findAvailablePort(preferredPort = 4317, maxScan = 100): Promise<number> {
  const start =
    Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort <= 65535
      ? preferredPort
      : 4317;

  const limit = Math.min(65535, start + Math.max(1, maxScan));
  for (let candidate = start; candidate <= limit; candidate++) {
    const check = await checkPortAvailable(candidate);
    if (check.available) {
      return candidate;
    }
  }

  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen({ port: 0, host: "127.0.0.1" }, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : start;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}
