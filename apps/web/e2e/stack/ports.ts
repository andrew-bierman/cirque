import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Each checkout gets its own three ports, so several can run this suite on one machine. */
const checkoutHash = createHash("sha256")
  .update(fileURLToPath(new URL(".", import.meta.url)))
  .digest()
  .readUInt32BE(0);
const basePort = process.env.CI ? 4180 : 15_000 + (checkoutHash % 1_500) * 3;

export const FEEDS_PORT = basePort;
export const API_PORT = basePort + 1;
export const WEB_PORT = basePort + 2;

export const FEEDS_URL = `http://127.0.0.1:${FEEDS_PORT}`;
export const API_URL = `http://127.0.0.1:${API_PORT}`;
export const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

/** Local D1, R2 and the built site live here, away from the site's normal build output. */
export const STATE_DIR = path.join(tmpdir(), `cirque-e2e-stack-${basePort}`);
