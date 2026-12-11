import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createCirqueServer } from "./server";

serveStdio(() => createCirqueServer(process.env.CIRQUE_API_ORIGIN));
