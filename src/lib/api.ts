// The website's only link to the backend: one URL, and the operations in contract.ts.
import type { Operations } from "../../supabase/functions/_shared/scheduler/contract.ts";

export * from "../../supabase/functions/_shared/scheduler/contract.ts";

export const API_URL: string | undefined = import.meta.env.VITE_API_URL;

export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function request<Op extends keyof Operations>(
  op: Op,
  args: Operations[Op]["args"],
  token?: string,
): Promise<Operations[Op]["result"]> {
  if (!API_URL) throw new RequestError(0, "Launch Window isn't connected to its API yet (VITE_API_URL).");
  let res: Response;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ ...args, op }),
    });
  } catch {
    throw new RequestError(0, "Couldn't reach Launch Window. Check your connection and try again.");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new RequestError(res.status, body?.error ?? `Something went wrong (${res.status}).`);
  return body;
}
