/* Shapes returned by /api/v1. The source of truth is api/_lib/tradie.js, jobs.js and growth.js. */
export type JobStatus = "offers" | "booked" | "on_way" | "close_by" | "arrived" | "completed" | "confirmed" | "disputed" | "cancelled" | "no_offers";
export type TradieStatus = "applied" | "verifying" | "active" | "suspended" | "rejected" | "left";
export type DocKind = "licence" | "insurance" | "id";

export interface AppConfig {
  brand: string; domain: string; support_phone: string; tradie_email: string; zone: string;
  postcodes: { postcode: string; name: string }[];
  trades: { id: string; label: string; callout: number }[];
  hours: string; exclusive_territories: boolean; booking_page: string | null; free_months: number; monthly_fee: number;
  rules: { offer_window_sec: number; late_grace_min: number; max_offers: number; auto_release_hours: number; payout_days: string; no_access_wait_min: number; max_message: number };
  tracking: { ping_seconds: number; min_move_metres: number; max_accuracy_metres: number };
  min_app_version: string | null;
}

export interface Tradie {
  id: string; status: TradieStatus; first_name: string; last_name: string; email: string; business_name: string; abn: string;
  trades: string[]; postcodes: string[]; work_days: string[]; vehicle: string | null;
  licence_number: string; licence_expiry: string | null; insurance_expiry: string | null;
  docs_received: DocKind[] | null; verified: boolean; id_check: string | null; online: boolean; payouts_enabled: boolean; has_stripe: boolean;
  saas_free_until: string | null; rating: number | null; rating_count: number; jobs_done: number;
}
export interface Territory { id: string; postcode: string; suburb: string | null; trade: string; tier: "primary" | "backup"; monthly_fee: number; status: string }
export interface Me {
  phone: string; tradie: Tradie | null; draft?: { data: Record<string, unknown>; step: number } | null;
  territories?: Territory[]; stats?: { today: number; pending: number; on_time: number; jobs: number };
}

export interface TimeWindow { start: number; end: number }
export interface Job {
  id: string; status: JobStatus; trade: string; issue: string; description: string | null; when: string | null;
  suburb: string; postcode: string; address: string | null; access: string | null; at: { lat: number; lng: number } | null;
  customer_name: string | null; call_out: number | null; arrive_by: number | null; booked_at: number | null; arrived_at: number | null;
  no_access_at: number | null; late: boolean | null; you_get: number | null; window: TimeWindow | null;
}
export interface OpenJob extends Job { expires_at: number; price: { label: string; price: number; you_get: number } | null; closes_in_min: number | null }
export interface SentOffer { job_id: string; issue: string; suburb: string; eta_min: number; you_get: number }
export interface Feed { online: boolean; status: TradieStatus; job: Job | null; offers: OpenJob[]; sent: SentOffer[]; waiting: Job[] }

export interface Message { id: number; from: "customer" | "tradie" | "system"; body: string; via: string; at: number }
export interface Messages { messages: Message[]; open: boolean; calls: boolean; texts_reply: boolean }

export interface Payout {
  id: string | number; job_id: string; kind: string; issue: string; suburb: string; gross: number; platform_fee: number; amount: number;
  status: string; release_after: number | null; released_at: number | null; note: string | null; created_at: number;
}
export interface Earnings { totals: { pending: number; week: number; month: number; all_time: number; fees: number }; payouts: Payout[]; payouts_enabled: boolean; saas_free_until: string | null }
export interface Reviews {
  rating: number | null; rating_count: number; google_rating: number | null; google_count: number | null; counts: { stars: number; n: number }[];
  reviews: { job_id: string; issue: string; rating: number; review: string | null; reply: string | null; at: string | null; postcode: string }[];
}
export interface Referrals {
  code: string; count: number; joined: number; per_reward: number; reward_days: number; next_in: number; free_months: number;
  referrals: { id: string; business_name: string; status: TradieStatus; counted: boolean }[];
}
export interface TrackReply { ok: boolean; status: JobStatus; away_m: number | null; eta_min: number | null; at_door: boolean }
