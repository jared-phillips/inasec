# Airtable model (MVP)

One base, `Tradetap`. Field names match the payloads the apps send, so Make mappings are one-to-one.

## Tradies
| Field | Type | Notes |
|---|---|---|
| tradie_id | Formula `RECORD_ID()` | |
| first_name, last_name, mobile, email, business_name | Text | |
| abn | Text | |
| business_type | Single select | Sole trader, Company, Partnership, Trust |
| years_operating | Single select | |
| team_size | Single select | Workers comp required unless "Just me" |
| website, google_profile | URL | google_profile feeds the Google rating sync |
| abn_status, abn_entity_name | Text | From `/api/verify-tradie` |
| licence_number | Text | Autofilled on every offer |
| licence_type | Single select | Contractor, Qualified supervisor, Endorsed contractor |
| licence_expiry_stated, licence_file | Date, Attachment | What the tradie entered, plus a copy |
| licence_status, licence_expiry | Text, Date | Rechecked monthly |
| insurer, insurance_cover, insurance_expiry, insurance_file | Text, Select, Date, Attachment | Minimum $5M. Reminder 30 days before expiry |
| wc_policy, wc_expiry | Text, Date | Workers comp |
| id_file | Attachment | Photo ID |
| ref1_name, ref1_phone, ref2_name, ref2_phone | Text | Called before the onboarding call |
| consent_references, code_of_conduct, on_platform, terms | Checkbox | |
| verified | Checkbox | ABN and licence both pass |
| needs_review | Checkbox | Raise in the onboarding call |
| onboarding_call | Date-time | From Calendly. Required before `status = active` |
| onboarding_rep | Text | From the Calendly event host |
| trades | Multi-select | plumber, electrician, locksmith, glazier, roofer, flood |
| base_postcode, radius_km | Text, Number | |
| availability | Multi-select | weekdays, evenings, weekends, overnight |
| status | Single select | applied, verifying, active, suspended |
| online | Checkbox | Set by the app toggle |
| push_subscription | Long text | Web push endpoint JSON |
| stripe_account_id | Text | Connect Express |
| saas_free_until | Date | Join date + 12 months |
| google_place_id, google_rating, google_count | Text, Number, Number | Daily sync |
| tradetap_rating, jobs_done, on_time_rate | Rollups from Jobs | |

## Jobs
| Field | Type | Notes |
|---|---|---|
| job_id | Text | e.g. TT-7K2QF |
| trade, issue, description, photos | Select, Text, Text, Attachment | |
| when | Single select | now, today, schedule |
| address, postcode, access | Text | |
| customer_name, customer_mobile, push_subscription | Text | |
| status | Single select | requested, offers, booked, on_way, close_by, arrived, completed, confirmed, cancelled, no_offers, handed_back, disputed |
| chosen_offer | Link to Offers | |
| tradie | Lookup from chosen_offer | |
| call_out, booking_fee | Currency | |
| arrive_by, arrived_at | Date-time | |
| late | Formula `IS_AFTER(arrived_at, DATEADD(arrive_by, 10, 'minutes'))` | |
| tradie_payout | Formula `IF(late, 0, call_out * 0.7)` | |
| stripe_payment_intent | Text | Manual capture, captured on arrival |
| completed_at, confirmed_at | Date-time | |
| rating, review | Number, Text | Customer rates the tradie |
| tradie_rating_of_customer | Number | |
| payout_status | Single select | waiting_confirmation, scheduled, paid, forfeited |

## Offers
| Field | Type |
|---|---|
| job | Link to Jobs |
| tradie | Link to Tradies |
| eta_min, call_out | Number, Currency |
| licence_number | Text (copied at offer time, for the record of who did what) |
| status | sent, chosen, not_chosen, withdrawn, expired |
| sent_at | Date-time |

## Waitlist
postcode, trade, mobile, created.

`data-model.sql` (Postgres/Supabase) is kept for later, when live GPS tracking comes in.
