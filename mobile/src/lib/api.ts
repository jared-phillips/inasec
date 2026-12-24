import { readToken } from "./store";

/* Every call goes to the same API as the web apps (api/v1.js). Nothing about jobs or money is decided on the phone. */
export const API_BASE = (process.env.EXPO_PUBLIC_API_BASE || "https://inasec.com.au/api/v1").replace(/\/$/, "");
export const SITE = API_BASE.replace(/\/api\/v1$/, "");

export class ApiError extends Error {
  constructor(message: string, public code: string, public status = 0) { super(message); }
}

let onSignedOut: () => void = () => {};
export function setOnSignedOut(fn: () => void) { onSignedOut = fn; }

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs);
  try { return await fetch(url, { ...init, signal: c.signal }); }
  catch { throw new ApiError("No connection. Check your signal and try again.", "offline"); }
  finally { clearTimeout(t); }
}

export async function http<T>(method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown): Promise<T> {
  const token = await readToken();
  const r = await request(path.startsWith("http") ? path : `${API_BASE}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  }, 20000);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    // upload-url puts its message in `error` and the code in `code`; v1 uses `message` and `error`.
    const code = j.message ? j.error : j.code || j.error || "error";
    if (r.status === 401 && code === "sign_in" && token) onSignedOut();
    throw new ApiError(j.message || (/\s/.test(j.error || "") ? j.error : "Something went wrong. Try again."), code, r.status);
  }
  return j as T;
}
export const get = <T>(path: string) => http<T>("GET", path);
export const post = <T>(path: string, body?: unknown) => http<T>("POST", path, body);

export const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
