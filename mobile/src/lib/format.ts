import type { AppConfig, JobStatus, TimeWindow } from "./types";

const TZ = "Australia/Sydney";
export const money = (n: number | null | undefined) => "$" + Number(n || 0).toFixed(2).replace(/\.00$/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const time = (ms: number | null | undefined) =>
  ms ? new Date(ms).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: TZ }).replace(/\s/g, "").toLowerCase() : "";
export const day = (v: number | string | null | undefined) =>
  v ? new Date(v).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: TZ }) : "";
export const longDate = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: TZ }) : "";
export const windowText = (w: TimeWindow) => `${day(w.start)}, ${time(w.start)} to ${time(w.end)}`;
export const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
export const etaLabel = (m: number) => (m < 60 ? `${m} min` : m === 60 ? "1 hr" : `${m / 60} hrs`);
export const distance = (m: number) => (m < 950 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);
export const tradeLabel = (c: AppConfig, id: string) => c.trades.find((t) => t.id === id)?.label ?? id;
export const suburbName = (c: AppConfig, pc: string) => c.postcodes.find((p) => p.postcode === pc)?.name ?? "";
export const initials = (a?: string | null, b?: string | null) => ((a || "")[0] || "") + ((b || "")[0] || "");

export const statusWord: Partial<Record<JobStatus, string>> = {
  booked: "Booked", on_way: "On your way", close_by: "Close by", arrived: "On site", completed: "Waiting on customer",
  confirmed: "Done", disputed: "Problem reported", cancelled: "Cancelled",
};

// Dates are typed as DD/MM/YYYY and the server takes that format. ISO comes back.
export const dateMask = (v: string) => {
  const d = v.replace(/\D/g, "").slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join("/");
};
export const isoToTyped = (v: string | null | undefined) => {
  if (!v) return "";
  const [y, m, d] = new Date(v).toLocaleDateString("en-CA", { timeZone: TZ }).split("-");
  return `${d}/${m}/${y}`;
};
export const dateError = (v: string): string | null => {
  if (!v) return null;
  const m = v.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return "Use DD/MM/YYYY.";
  const d = new Date(+m[3], +m[2] - 1, +m[1]);
  return d.getDate() === +m[1] && d.getMonth() === +m[2] - 1 ? null : "That date doesn't exist.";
};

export const olderThan = (a: string, b: string) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};
