# Unfair contract terms review

Draft, 13 October 2026. Prepared to brief a lawyer, not legal advice.

## Why this matters for Tradetap

- Both the customer terms and the tradie terms are **standard form contracts**: the same for everyone and not negotiated. The unfair contract terms (UCT) regime in the Australian Consumer Law covers standard form contracts with consumers and with small businesses (fewer than 100 employees, or under $10M turnover). Almost every tradie qualifies.
- Since 9 November 2023, an unfair term is void **and** using one can attract civil penalties. Each contract containing the term can be a separate contravention.
- A term is unfair if it (1) causes a significant imbalance in the parties' rights, (2) isn't reasonably necessary to protect Tradetap's legitimate interests, and (3) would cause detriment if relied on. Transparency counts: plain-English terms that are visible before sign-up are less likely to be unfair.
- **Coming up:**
  - **10 December 2026:** the privacy policy must describe automated decisions (done, privacy section 7).
  - **1 July 2027:** the unfair trading practices law starts. It bans drip pricing (the booking fee must sit next to the call-out price everywhere it appears), makes subscriptions easy to cancel online, and adds a general ban on manipulative design.

## Clause-by-clause

| # | Term | UCT risk | How the draft handles it | Still to decide |
|---|---|---|---|---|
| 1 | **Late arrival: tradie loses call-out payout** (tradie terms 5) | High. A one-way financial consequence can look like a penalty, and losing the full payout for 11 minutes late could be called disproportionate. | Framed as a condition of payment, not a penalty. Payable on arrival within 10 minutes of the tradie's own time. The tradie sets the time, there's a carve-out for causes outside their control, and a person reviews claims within 24 hours. | Lawyer to confirm it isn't a penalty at law. Consider a sliding scale (e.g. 50% at 10–30 min late) if they're uncomfortable. |
| 2 | **Keep call-outs on Tradetap** (tradie terms 9) | Medium. A broad non-solicitation or restraint is a classic UCT and restraint-of-trade issue. | Narrowed to "don't divert a booked job off platform". Repeat work for the same customer is expressly allowed. | Board decision was "keep call-outs on platform". The draft is narrower on purpose. |
| 3 | **Customer must confirm within 20 business days or account may close** (customer terms 8, 12) | Medium. Losing an account automatically, with no warning, is one-sided. | No automatic closure. Reminders first, the job is treated as complete after 20 business days, and suspension only for repeated failure, with notice and a chance to respond. | Comfortable that "treat as complete" is enough deterrent. |
| 4 | **Suspension of tradies** (tradie terms 13) | High if one-sided. Termination at will without reasons is on the ACL's list of example unfair terms. | Immediate suspension only for licence or insurance lapse, safety or serious misconduct, with reasons and 5 business days to respond. Otherwise 14 days to remedy. A mutual 30-day termination for convenience, and the tradie can leave any time. | Fine as drafted. |
| 5 | **Changing terms and fees** (tradie 6.4 and 14, customer 15) | High. Unilateral variation is the most common UCT finding. | 30 days' notice and the right to exit with no cost, for tradies. Customer changes never apply to existing bookings. | Fine as drafted. |
| 6 | **Liability limits and indemnity** (tradie 12, customer 11) | High. One-way caps and broad indemnities are listed examples. | Indemnity reduced to the extent Tradetap contributed. The cap is mutual (12 months' fees), carved out for injury, property damage, fraud and money owed. Customer consumer guarantees aren't limited. Tradetap can't limit them for household services anyway. | Lawyer to check the cap amount works with Tradetap's insurance. |
| 7 | **Chargebacks** (tradie terms 7.4) | Medium. Passing all chargeback losses to the tradie is one-sided. | Recovered from the tradie only when caused by no-show or their conduct. | Fine. |
| 8 | **Ranking and dispatch** (tradie 11, customer 4) | Low if transparent. Undisclosed ranking factors could mislead. | Factors listed, with no paid ranking and notice of changes. | Add acceptance and on-time rate to the dispatch logic only when they're actually built. |
| 9 | **Subscription** (tradie terms 6.2) | Medium now, higher after July 2027. | Reminder 30 days before the first charge, cancel online any time, ends at the end of the paid month. | Build the online cancel button before charging. |
| 10 | **Booking fee display** (customer terms 5) | Drip pricing: ACCC enforcement now, outright ban from 1 July 2027. | The fee appears next to the call-out on the pricing page, on every offer card and at checkout. | Done in the site and app. |
| 11 | **Customer cancellation fee** (customer terms 6) | Medium. A fee that isn't a genuine pre-estimate of loss looks unfair. | Recommended (13 Oct): free before set-off, in the first 5 min, or if the tradie is 10+ min late. Otherwise a flat $49 incl. booking fee, $35 to the tradie (about 30 to 40 min of a tradie's time plus travel). Shown on the pay screen before booking and again before cancelling. Logic lives in one function (`TT_cancelTerms`) and is tested. | Sign off the $49 / $35 split. Ask the lawyer whether $49 is a defensible pre-estimate. |
| 12 | **Late tradie: customer remedy** (customer terms 6) | Low, but fairness and reputation. | The customer can cancel free once the tradie is 10+ minutes late. Built into the app. | Confirmed. |
| 13 | **Reviews** (customer 9, tradie 11) | ACL misleading-conduct risk if negative reviews are suppressed. | Removal only for false, abusive or irrelevant reviews, never for being negative. | Write internal moderation rules. |
| 14 | **Platform share %** (tradie terms 6.1) | None if clear. | 30% placeholder. | Confirm 30% or 33% before publishing. |

## Other points for the lawyer

1. **Agency model.** The terms say Tradetap collects the call-out *on the tradie's behalf* and the repair contract is between customer and tradie. Confirm this keeps Tradetap outside the Home Building Act 1989 (NSW) contractor licensing and contract requirements, and how GST should be invoiced (agent, or principal for the call-out).
2. **Digital labour platforms.** Fair Work Act "employee-like" provisions (from August 2024). Confirm the independence clauses (tradie terms 2) are adequate. Tradies can decline without penalty, set repair prices and work elsewhere.
3. **Privacy Act small business exemption.** Tradetap may be under $3M turnover, but disclosing customer information to tradies as part of the paid service may count as "trading in personal information". The draft assumes full Australian Privacy Principles compliance either way.
4. **Photo ID handling.** We propose deleting ID within 30 days of verification. Confirm this suits any record-keeping duty.
5. **Spam Act.** The tradie outreach email sequence needs consent or an inferred-consent basis, plus an unsubscribe link.
6. **Insurance.** Public liability, professional indemnity and cyber cover for Tradetap. Align the liability cap with them.
7. **Entity details.** ACN (704 570 730) and ABN (39 704 570 730) are now filled in. Registered address is Sydney NSW 2000.

## Before publishing

- [ ] Lawyer review of all three documents and this table
- [ ] Decisions in the "Still to decide" column
- [ ] Remove "Draft for legal review" banners and highlights
- [x] Insert entity details and contact emails
- [ ] Customer consent line in the app links to the final terms (done in prototype)
- [ ] Tradie application checkbox links to the final tradie terms (done in prototype)
