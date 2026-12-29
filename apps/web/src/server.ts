import handler from "@tanstack/react-start/server-entry";
import { handleWebRequest } from "./lib/server-handler";

export default {
  async fetch(request: Request, ...rest: unknown[]): Promise<Response> {
    return handleWebRequest(request, (req) =>
      (
        handler.fetch as (
          incoming: Request,
          ...args: unknown[]
        ) => Promise<Response>
      )(req, ...rest),
    );
  },
};
