import { test, expect, vi } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { scan, attachment } from "../src/provider";

test.skipIf(!process.env.ZOEMAIL_CLAMD_BIN)(
  "real clamd isolates rejected files and recovers without a bypass",
  async () => {
    const dir = mkdtempSync("/tmp/zmav-"),
      socket = dir + "/av.sock",
      config = dir + "/clamd.conf";
    const clean = Buffer.from("business correspondence");
    // Standard harmless EICAR test file, assembled in memory only.
    const eicar = Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}" + "$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
    expect(eicar.length).toBe(68);
    const substitute = ["DatabaseDirectory", "CVDCertsDirectory"]
      .map((key, i) => {
        const value = process.env[i ? "ZOEMAIL_CLAMD_CERTS" : "ZOEMAIL_CLAMD_DATABASE"];
        if (!value) return "";
        if (!/^\/[\w./-]+$/.test(value)) throw Error("Invalid signature path");
        return key + " " + value + "\n";
      })
      .join("");
    vi.stubEnv("ZOEMAIL_CLAMD_SOCKET", socket);
    try {
      writeFileSync(
        config,
        readFileSync("clamd.conf", "utf8")
          .replace(/^User .*$/m, "")
          .replace(/^LocalSocket .*$/m, "LocalSocket " + socket) +
          "\n" +
          substitute,
      );
      for (let run = 0; run < 2; run++) {
        const start = performance.now();
        const child = spawn(process.env.ZOEMAIL_CLAMD_BIN!, ["--config-file=" + config], {
          stdio: "ignore",
        });
        const done = once(child, "exit");
        try {
          await vi.waitFor(
            () => {
              expect(existsSync(socket)).toBe(true);
            },
            { timeout: 90000, interval: 200 },
          );
          const ready = performance.now();
          await Promise.all(Array.from({ length: 3 }, () => scan(clean)));
          const end = performance.now();
          await expect(scan(eicar)).rejects.toThrow("UNSAFE_ATTACHMENT");
          expect(() => attachment("large.txt", Buffer.alloc(5242881), 5242881)).toThrow(
            "UNSAFE_ATTACHMENT",
          );
          console.log(
            "METRIC clamd",
            run,
            Math.round(ready - start),
            Math.ceil(end - ready),
            execFileSync("ps", ["-p", String(child.pid), "-o", "rss=,%cpu=,time="], {
              encoding: "utf8",
            }).trim(),
          );
        } finally {
          child.kill("SIGTERM");
          await done;
        }
        await expect(scan(clean)).rejects.toThrow("SCANNER_UNAVAILABLE");
      }
      const stalled = createServer((client) => client.resume());
      stalled.listen(socket);
      await once(stalled, "listening");
      try {
        await expect(scan(clean)).rejects.toThrow("SCANNER_UNAVAILABLE");
      } finally {
        stalled.close();
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  220000,
);
