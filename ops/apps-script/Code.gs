/**
 * InaSec Ops: Apps Script for the "InaSec Ops" Google Sheet.
 * Replaces the Airtable base and the Make scenarios with free Google tools.
 *
 * Paste this whole file into the sheet's Extensions > Apps Script editor (replace everything),
 * save, then run from the "InaSec" menu in the sheet:
 *   1. Set up or repair the sheet
 *   2. Create the forms
 *   3. Install automations
 *   4. Run self-test
 * Then Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone) and put the
 * /exec URL in the site's config.js (appsScriptUrl).
 *
 * Production (22 Oct 2026): the apps run on Vercel + Neon Postgres. Put the API URL in Config > app_api_url and
 * the shared secret in Script properties > OPS_SHARED_SECRET, then re-run "3. Install automations". From then on:
 *  - every minute, syncFromApp() copies every change (tradies, jobs, offers, fee cards, messages, payments, payouts) into the tabs
 *    and emails ops about anything that needs a person (new applications, no offers, problems, failed payouts);
 *  - edits ops make here go back to the app: Tradies.status (approve/suspend), notes, Google rating,
 *    the Jobs.ops_action dropdown (hold_payout, release_payout, cancel_and_refund), and the Fee cards tab
 *    (each tradie's call-out prices and InaSec' share, optionally per repair type);
 *  - the old web endpoints for jobs and applications are switched off so nothing is recorded twice.
 *
 * Rules kept here:
 *  - No documents or ID numbers ever reach this script. Payload keys that look like files are dropped.
 *  - Prices are worked out here from the Config tab, never taken from the browser.
 *  - No secret keys in this file. If one is ever needed, use Project Settings > Script properties.
 *  - Columns are found by header name, so the sheet can be reordered safely.
 */

const TZ = 'Australia/Sydney';
const FORMS_FOLDER_ID = '0ADVXn0nZpWihUk9PVA'; // InaSec shared drive (Workspace)
const MAX_ROWS = 2000;
let TEST_MODE = false;

// ---------------------------------------------------------------- schema
// kind: t text (stored as plain text), dt date-time, d date, cur currency, n number, b checkbox
const LISTS = {
  trades: ['plumber', 'electrician', 'locksmith', 'glazier', 'roofer', 'flood'],
  tradie_status: ['applied', 'verifying', 'active', 'suspended', 'rejected', 'left'],
  business_type: ['Sole trader', 'Company', 'Partnership', 'Trust'],
  years_operating: ['Less than 1', '1 to 3', '3 to 5', '5 to 10', '10+'],
  team_size: ['Just me', '2 to 5', '6 to 20', '20+'],
  licence_type: ['Contractor', 'Qualified supervisor', 'Endorsed contractor'],
  insurance_cover: ['$5M', '$10M', '$20M', 'Other'],
  id_check: ['Passed', 'Failed', 'Expired'],
  job_status: ['requested', 'offers', 'booked', 'on_way', 'close_by', 'arrived', 'completed', 'confirmed',
    'cancelled', 'no_offers', 'handed_back', 'disputed', 'no_access'],
  when: ['now', 'today', 'schedule'],
  payout_status: ['waiting_confirmation', 'scheduled', 'paid', 'forfeited', 'held', 'failed'],
  offer_status: ['sent', 'chosen', 'not_chosen', 'withdrawn', 'expired', 'handed_back'],
  ops_action: ['hold_payout', 'release_payout', 'cancel_and_refund', 'confirm_arrival'],
  // Credentials > ops_action. Most credentials need nobody here (ABNs and NSW licences are checked against
  // the register, Stripe checks identity, declared ones are the tradie's to keep current); these are for the
  // ones no API answers -- an ARCtick number, a Queensland or Victorian licence -- and for undoing a mistake.
  cred_action: ['checked', 'rejected', 'recheck tradie'],
  cred_kind: ['abn', 'licence', 'arctick', 'stripe_id', 'public_liability', 'workers_comp', 'police_check', 'warranty'],
  cred_status: ['declared', 'verified', 'failed', 'expired', 'removed'],
  arrival_proof: ['code', 'customer_confirmed', 'no_access_evidence', 'ops', 'unconfirmed'],
  no_offers_cause: ['none_online', 'all_busy'],
  callback_status: ['new', 'called', 'booked', 'referred', 'closed'],
  tier: ['fast', 'hour', 'hrs3', 'later'],
  quote_status: ['sent', 'approved', 'declined', 'paid', 'failed', 'withdrawn'],
  payment_status: ['pending', 'held', 'captured', 'cancelled', 'failed', 'refunded'],
  payout_state: ['pending', 'held', 'released', 'forfeited', 'failed', 'reversed'],
  request_type: ['Complaint', 'Cancellation fee dispute', 'Privacy: access', 'Privacy: correction',
    'Privacy: deletion', 'Privacy: marketing opt-out', 'Privacy: complaint', 'Other'],
  request_status: ['open', 'acknowledged', 'waiting on customer', 'closed'],
  yes_no: ['Yes', 'No', 'Unsure']
};

const SCHEMA = {
  Tradies: {
    key: 'tradie_id',
    cols: [['tradie_id', 't'], ['applied_at', 'dt'], ['status', 't', 'tradie_status'], ['business_name', 't'],
      ['first_name', 't'], ['last_name', 't'], ['mobile', 't'], ['email', 't'], ['abn', 't'],
      ['business_type', 't', 'business_type'], ['years_operating', 't', 'years_operating'], ['team_size', 't', 'team_size'],
      ['website', 't'], ['google_profile', 't'], ['trades', 't'], ['base_postcode', 't'], ['radius_km', 'n'],
      ['availability', 't'], ['vehicle', 't'], ['licence_number', 't'], ['licence_type', 't', 'licence_type'],
      ['licence_expiry_stated', 't'], ['licence_status', 't'], ['licence_expiry', 'd'], ['abn_status', 't'],
      ['abn_entity_name', 't'], ['insurer', 't'], ['insurance_cover', 't', 'insurance_cover'], ['insurance_expiry', 'd'],
      ['wc_policy', 't'], ['wc_expiry', 'd'],
      ['code_of_conduct', 'b'], ['on_platform', 'b'], ['terms', 'b'], ['verified', 'b'],
      ['needs_review', 'b'], ['onboarding_call', 'dt'], ['onboarding_rep', 't'], ['online', 'b'], ['stripe_account_id', 't'],
      ['saas_free_until', 'd'], ['google_place_id', 't'], ['google_rating', 'n'], ['google_count', 'n'], ['referral', 't'],
      ['postcodes', 't'], ['payouts_enabled', 'b'], ['approved_at', 'dt'], ['app_rating', 'n'], ['last_seen_at', 'dt'],
      ['docs_ref', 't'], ['docs_received', 't'], ['id_check', 't', 'id_check'], ['id_checked_at', 'dt'], ['id_checked_by', 't'],
      ['id_deleted_at', 'dt'], ['id_check_note', 't'], ['privacy_flag', 't'], ['last_chased_at', 'dt'],
      ['activated_by', 't'], ['paused_trades', 't'], ['paused_reason', 't'], ['gst_registered', 'b'],
      ['onboarding_booked_at', 'dt'], ['onboarding_call_at', 'dt'],
      ['police_check_on', 'd'], ['warranty_months', 'n'], ['notes', 't']],
    fx: ['jobs_done', 'wizz_rating', 'late_count', 'licence_expiring_soon', 'insurance_expiring_soon', 'check_id_link']
  },
  Jobs: {
    key: 'job_id',
    cols: [['job_id', 't'], ['requested_at', 'dt'], ['status', 't', 'job_status'], ['trade', 't', 'trades'], ['issue', 't'],
      ['description', 't'], ['when', 't', 'when'], ['address', 't'], ['postcode', 't'], ['access', 't'], ['customer_name', 't'],
      ['customer_mobile', 't'], ['customer_email', 't'], ['tradie_id', 't'], ['offer_ref', 't'], ['call_out', 'cur'],
      ['booking_fee', 'cur'], ['arrive_by', 'dt'], ['booked_at', 'dt'], ['arrived_at', 'dt'], ['completed_at', 'dt'],
      ['confirmed_at', 'dt'], ['cancelled_at', 'dt'], ['cancel_fee', 'cur'], ['cancel_reason', 't'],
      ['stripe_payment_intent', 't'], ['rating', 'n'], ['review', 't'], ['tradie_rating_of_customer', 'n'], ['problem', 't'],
      ['payout_status', 't', 'payout_status'], ['payout_hold', 'b'], ['quote_total', 'cur'], ['quote_status', 't', 'quote_status'],
      ['handed_back_by', 't'], ['ops_action', 't', 'ops_action'],
      ['photos_ref', 't'], ['job_token_hash', 't'], ['last_chased_at', 'dt'], ['notes', 't'],
      ['window_start', 'dt'], ['window_end', 'dt'], ['wizz_pct', 'n'], ['no_access_evidence', 't'],
      ['no_offers_cause', 't', 'no_offers_cause'], ['late_told_at', 'dt'], ['tracking_lost_at', 'dt'],
      ['repair_agreed', 'cur'], ['repair_note', 't'], ['repair_at', 'dt'], ['repair_disputed_at', 'dt'], ['repair_dispute', 't'],
      ['credit', 'cur'], ['reattempt_of', 't'], ['reattempt_credit', 'cur'], ['reattempt_used_on', 't'],
      ['arrival_proof', 't', 'arrival_proof'], ['arrival_verified_at', 'dt']],
    fx: ['customer_total', 'late', 'wizz_share', 'tradie_payout', 'confirm_overdue']
  },
  Offers: {
    key: 'offer_ref',
    cols: [['offer_ref', 't'], ['sent_at', 'dt'], ['job_id', 't'], ['tradie_id', 't'], ['eta_min', 'n'], ['call_out', 'cur'],
      ['licence_number', 't'], ['status', 't', 'offer_status'], ['notes', 't'], ['band', 't'], ['tier', 't', 'tier'], ['wizz_pct', 'n'], ['fee_card_id', 't']],
    fx: ['tradie_name']
  },
  // Each tradie's call-out prices and InaSec' share. Edit a row here and it's saved to the app.
  // Leave tradie_id blank for everyone, trade blank for every repair type. A new row gets its fee_card_id from the app.
  'Fee cards': {
    key: 'fee_card_id',
    cols: [['fee_card_id', 't'], ['tradie_id', 't'], ['business_name', 't'], ['trade', 't', 'trades'], ['fast_30min', 'cur'],
      ['within_1hr', 'cur'], ['within_3hr', 'cur'], ['later_today', 'cur'], ['wizz_pct', 'n'], ['switched_off', 'b'], ['note', 't'], ['updated_by', 't'], ['updated_at', 'dt']],
    fx: []
  },
  /*
    Every licence, certificate and check we hold, one row each. The tradie keeps these current in their own
    app; this tab is for seeing the state of them and for checking by hand the ones no register will answer.
    An expired row pauses the trades that credential covers (Tradies > paused_trades) and nothing else.
  */
  Credentials: {
    key: 'credential_id',
    cols: [['credential_id', 't'], ['tradie_id', 't'], ['business_name', 't'], ['kind', 't', 'cred_kind'],
      ['state', 't'], ['number', 't'], ['issuer', 't'], ['detail', 't'], ['expiry', 'd'], ['issued_on', 'd'],
      ['status', 't', 'cred_status'], ['verify_status', 't'], ['verified_at', 'dt'], ['doc_on_file', 'b'],
      ['declared_at', 'dt'], ['days_left', 'n'], ['ops_action', 't', 'cred_action'], ['notes', 't']],
    fx: []
  },
  Messages: {
    key: 'message_id',
    cols: [['message_id', 't'], ['sent_at', 'dt'], ['job_id', 't'], ['from', 't'], ['via', 't'], ['texted', 'b'], ['body', 't']], fx: []
  },
  Quotes: {
    key: 'quote_id',
    cols: [['quote_id', 't'], ['sent_at', 'dt'], ['job_id', 't'], ['tradie_id', 't'], ['items', 't'], ['total', 'cur'],
      ['status', 't', 'quote_status'], ['decided_at', 'dt'], ['note', 't']], fx: []
  },
  Payments: {
    key: 'payment_id',
    cols: [['payment_id', 't'], ['created_at', 'dt'], ['job_id', 't'], ['kind', 't'], ['amount', 'cur'], ['captured', 'cur'],
      ['refunded', 'cur'], ['status', 't', 'payment_status'], ['stripe_payment_intent', 't']], fx: []
  },
  Payouts: {
    key: 'payout_id',
    cols: [['payout_id', 't'], ['created_at', 'dt'], ['tradie_id', 't'], ['job_id', 't'], ['kind', 't'], ['gross', 'cur'],
      ['platform_fee', 'cur'], ['amount', 'cur'], ['status', 't', 'payout_state'], ['release_after', 'dt'], ['released_at', 'dt'],
      ['stripe_transfer_id', 't'], ['note', 't']], fx: []
  },
  Waitlist: {
    key: 'created',
    cols: [['created', 'dt'], ['mobile', 't'], ['postcode', 't'], ['trade', 't'], ['notified_at', 'dt']], fx: []
  },
  Requests: {
    key: 'received_at',
    cols: [['received_at', 'dt'], ['type', 't', 'request_type'], ['name', 't'], ['email', 't'], ['mobile', 't'], ['job_id', 't'],
      ['details', 't'], ['outcome_wanted', 't'], ['status', 't', 'request_status'], ['owner', 't'], ['acknowledged_at', 'dt'],
      ['closed_at', 'dt'], ['resolution', 't'], ['source', 't']],
    fx: ['due_by', 'days_left']
  },
  Incidents: {
    key: 'reported_at',
    cols: [['reported_at', 'dt'], ['reported_by', 't'], ['what_happened', 't'], ['data_involved', 't'], ['people_affected', 't'],
      ['contained', 't', 'yes_no'], ['actions_taken', 't'], ['serious_harm_likely', 't', 'yes_no'], ['oaic_notified_at', 'dt'],
      ['people_notified_at', 'dt'], ['root_cause', 't'], ['closed_at', 'dt']],
    fx: ['assess_by']
  },
  'Evidence log': {
    key: 'date',
    cols: [['date', 'd'], ['control_id', 't'], ['check', 't'], ['result', 't'], ['done_by', 't'], ['link', 't']], fx: []
  },
  // People who need a trade we don't cover, or a job the app can't take. Call them back.
  Callbacks: {
    key: 'callback_id',
    cols: [['callback_id', 't'], ['created', 'dt'], ['mobile', 't'], ['trade', 't', 'trades'], ['postcode', 't'],
      ['detail', 't'], ['status', 't', 'callback_status'], ['notes', 't']], fx: []
  },
  Log: { key: 'at', cols: [['at', 'dt'], ['level', 't'], ['source', 't'], ['message', 't']], fx: [] }
};

const CONFIG_DEFAULTS = [
  ['booking_fee', 6.99, 'Paid by the customer, kept by InaSec'],
  ['platform_share', 0.30, 'Share of the call-out kept by InaSec. TO BE CONFIRMED (30 to 33%)'],
  ['tier1_max_min', 30, 'Band 1: there under 30 min'], ['tier1_price', 190, 'Call-out, excluding the booking fee'],
  ['tier2_max_min', 60, 'Band 2: there in 30 min to 1 hr'], ['tier2_price', 150, ''],
  ['tier3_max_min', 180, 'Band 3: there in 1 to 3 hrs'], ['tier3_price', 135, ''],
  ['tier4_max_min', 600, 'Band 4: later today (before closing)'], ['tier4_price', 120, 'Defaults only. Each tradie\'s real prices are on the Fee cards tab.'],
  ['cancel_fee', 49, 'Charged after the tradie sets off. Includes the booking fee.'],
  ['cancel_tradie_gets', 35, 'Paid to the tradie out of the cancellation fee'],
  ['free_cancel_min', 5, 'Free cancellation window after booking'],
  ['no_access_wait_min', 15, 'Tradie waits this long before the call-out becomes payable'],
  ['late_grace_min', 20, 'More than this late on their own ETA: tradie forfeits the call-out payout'],
  ['offer_window_sec', 120, 'Tradie has this long to respond to an offer'],
  ['max_offers', 3, 'Offers shown to the customer'],
  ['no_tradie_min', 20, 'No offers after this long: tell the customer, release the hold'],
  ['confirm_business_days', 20, 'Customer must confirm the job within this many business days'],
  ['confirm_calendar_days', 28, 'Used by the confirm_overdue column (about 20 business days)'],
  ['id_max_days', 30, 'Photo ID is deleted after the check, and never kept longer than this'],
  ['id_check_warn_days', 7, 'Privacy Monitor flags an unchecked ID after this many days'],
  ['open_hour', 7, 'Service hours start (Sydney time)'], ['close_hour', 22, 'Service hours end'],
  ['zone_postcodes', '2021,2022,2024,2025,2026,2027,2028,2029,2031,2032,2033,2034,2035,2036', 'Eastern Suburbs launch zone'],
  ['ops_email', 'ops@inasec.com.au', 'Where alerts go. Use your own address until Workspace is set up.'],
  ['from_alias', 'hello@inasec.com.au', 'Send-as alias for automated emails. Set it up in Gmail first, or emails go from the account address.'],
  ['from_name', 'InaSec', ''],
  ['reply_to', 'support@inasec.com.au', ''],
  ['tradies_email', 'tradies@inasec.com.au', ''],
  ['booking_page_url', '', 'Google Calendar booking page for the onboarding call (replaces Calendly)'],
  ['booking_calendar_id', 'primary', "Calendar that holds the booking page. 'primary' = the script owner's calendar."],
  ['onboarding_event_keyword', 'Intro Call', 'Booked events whose title contains this are treated as onboarding calls'],
  ['verify_api_url', '', 'Full URL of /api/verify-tradie once the site is on Vercel. Blank = mark needs_review.'],
  ['storm_feed_url', 'http://www.bom.gov.au/fwo/IDZ00054.warnings_nsw.xml', 'BOM NSW warnings. Confirm the feed ID before relying on it.'],
  ['storm_keywords', 'Severe Thunderstorm,Flood,Damaging Winds,Heavy Rain,Severe Weather', 'The app also pushes and texts these warnings to tradies itself (config.js weatherAlerts).'],
  ['site_url', 'https://inasec.com.au', ''],
  ['admin_url', 'https://inasec.com.au/admin/', 'ID check screen on Vercel. Used by the check_id_link column.'],
  ['app_api_url', '', 'Production API, e.g. https://inasec.com.au/api/v1. When set: this sheet mirrors the app every minute, ops edits go back to the app, and the old web endpoints are off.'],
  ['intake_paused', false, 'TRUE = the web endpoint turns away new job requests (use in an outage)'],
  ['require_job_token', false, 'TRUE once the customer app sends job_token with status and confirm events'],
  ['complaint_form_url', '', 'Filled by Create the forms'],
  ['privacy_form_url', '', 'Filled by Create the forms'],
  ['incident_form_url', '', 'Filled by Create the forms']
];

// ---------------------------------------------------------------- menu
function onOpen() {
  SpreadsheetApp.getUi().createMenu('InaSec')
    .addItem('1. Set up or repair the sheet', 'setup')
    .addItem('2. Create the forms', 'createForms')
    .addItem('3. Install automations', 'installTriggers')
    .addItem('4. Run self-test', 'selfTest')
    .addSeparator()
    .addItem('Run daily jobs now', 'dailyJobs')
    .addItem('Run privacy monitor now', 'privacyMonitorManual')
    .addItem('Sync onboarding bookings now', 'syncOnboardingBookings')
    .addItem('Sync from the app now', 'syncFromApp')
    .addItem('Re-sync everything from the app', 'resyncAllFromApp')
    .addToUi();
}

// ---------------------------------------------------------------- setup
function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);
  ss.setSpreadsheetLocale('en_AU');
  const order = ['README', 'Dashboard'].concat(Object.keys(SCHEMA).filter(t => t !== 'Log'), ['Config', 'Lists', 'Log']);
  order.forEach(name => { if (!ss.getSheetByName(name)) ss.insertSheet(name); });
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);
  order.forEach((name, i) => { ss.setActiveSheet(ss.getSheetByName(name)); ss.moveActiveSheet(i + 1); });

  buildLists_(ss.getSheetByName('Lists'));
  buildConfig_(ss.getSheetByName('Config'));
  Object.keys(SCHEMA).forEach(t => buildTab_(ss.getSheetByName(t), SCHEMA[t]));
  buildFormulas_(ss);
  buildDashboard_(ss.getSheetByName('Dashboard'));
  buildReadme_(ss.getSheetByName('README'));
  HDR_CACHE = {};
  ss.setActiveSheet(ss.getSheetByName('Dashboard'));
  log_('info', 'setup', 'Sheet set up or repaired');
  toast_('Sheet set up. Next: InaSec > 2. Create the forms.');
}

function styleHeader_(range, formula) {
  range.setFontWeight('bold').setFontColor('#FFFFFF').setBackground(formula ? '#5B6B8C' : '#1F3864')
    .setFontFamily('Arial').setVerticalAlignment('middle');
}

function buildTab_(sh, spec) {
  let head = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String) : [];
  const inputNames = spec.cols.map(c => c[0]);
  // add missing input columns just before the first formula column (or at the end)
  inputNames.forEach((name, i) => {
    if (head.indexOf(name) !== -1) return;
    const firstFx = head.findIndex(h => spec.fx.indexOf(h) !== -1);
    const at = firstFx === -1 ? head.length + 1 : firstFx + 1;
    if (at <= head.length) sh.insertColumnBefore(at); else if (sh.getMaxColumns() < at) sh.insertColumnAfter(sh.getMaxColumns());
    sh.getRange(1, at).setValue(name);
    head.splice(at - 1, 0, name);
  });
  spec.fx.forEach(name => {
    if (head.indexOf(name) !== -1) return;
    const at = head.length + 1;
    if (sh.getMaxColumns() < at) sh.insertColumnAfter(sh.getMaxColumns());
    sh.getRange(1, at).setValue(name);
    head.push(name);
  });
  if (sh.getMaxRows() < MAX_ROWS) sh.insertRowsAfter(sh.getMaxRows(), MAX_ROWS - sh.getMaxRows());
  const n = MAX_ROWS - 1;
  spec.cols.forEach(([name, kind, list]) => {
    const c = head.indexOf(name) + 1;
    styleHeader_(sh.getRange(1, c), false);
    const body = sh.getRange(2, c, n, 1);
    const fmt = { t: '@', dt: 'yyyy-mm-dd hh:mm', d: 'yyyy-mm-dd', cur: '$#,##0.00', n: '0.##' }[kind];
    if (fmt) body.setNumberFormat(fmt);
    if (kind === 'b') body.setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
    else if (list) body.setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInList(LISTS[list], true).setAllowInvalid(true).build());
    sh.setColumnWidth(c, kind === 't' && /description|notes|review|details|what_happened|message|address|resolution/.test(name) ? 240 : 120);
  });
  spec.fx.forEach(name => {
    const c = head.indexOf(name) + 1;
    styleHeader_(sh.getRange(1, c), true);
    sh.setColumnWidth(c, 120);
    sh.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach(p => { if (p.getDescription() === 'fx:' + name) p.remove(); });
    sh.getRange(1, c, MAX_ROWS, 1).protect().setDescription('fx:' + name).setWarningOnly(true);
  });
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);
}

function buildLists_(sh) {
  sh.clear();
  Object.keys(LISTS).forEach((k, j) => {
    sh.getRange(1, j + 1).setValue(k);
    sh.getRange(2, j + 1, LISTS[k].length, 1).setValues(LISTS[k].map(v => [v]));
  });
  styleHeader_(sh.getRange(1, 1, 1, Object.keys(LISTS).length), false);
  sh.setFrozenRows(1);
}

function buildConfig_(sh) {
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, 3).setValues([['key', 'value', 'notes']]);
    styleHeader_(sh.getRange(1, 1, 1, 3), false);
  }
  const have = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(r => String(r[0])) : [];
  const add = CONFIG_DEFAULTS.filter(r => have.indexOf(r[0]) === -1);
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 3).setValues(add);
  sh.getRange(2, 2, sh.getLastRow() - 1, 1).setFontColor('#0000FF');
  const share = findRowByKey_(sh, 'platform_share');
  if (share) sh.getRange(share, 2).setNumberFormat('0%');
  // Keep the postcode list as text: Sheets otherwise reads "2021,2022,..." as one huge number.
  const zr = findRowByKey_(sh, 'zone_postcodes');
  if (zr) {
    const zc = sh.getRange(zr, 2).setNumberFormat('@');
    if (typeof zc.getValue() === 'number') zc.setValue(CONFIG_DEFAULTS.filter(r => r[0] === 'zone_postcodes')[0][1]);
  }
  sh.setColumnWidth(1, 200); sh.setColumnWidth(2, 260); sh.setColumnWidth(3, 520);
  sh.setFrozenRows(1);
  sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).forEach(p => p.remove());
  sh.protect().setDescription('Config: prices and rules').setWarningOnly(true);
  CFG = null;
}

function findRowByKey_(sh, key) {
  const v = sh.getRange(1, 1, sh.getLastRow(), 1).getValues();
  for (let i = 0; i < v.length; i++) if (String(v[i][0]) === key) return i + 1;
  return 0;
}

// A1 column range like Jobs!$X$2:$X for a header
function colRef_(ss, tab, name) {
  const h = headers_(tab);
  if (!h[name]) throw new Error('Missing column ' + tab + '.' + name);
  const L = columnLetter_(h[name]);
  const q = /\s/.test(tab) ? "'" + tab + "'" : tab;
  return q + '!$' + L + '$2:$' + L;
}
function rel_(tab, name) { const L = columnLetter_(headers_(tab)[name]); return L + '2:' + L; }
function cfgRef_(key) { return 'VLOOKUP("' + key + '",Config!$A:$B,2,FALSE)'; }
function columnLetter_(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

function buildFormulas_(ss) {
  HDR_CACHE = {};
  const J = (n) => colRef_(ss, 'Jobs', n), T = (n) => rel_('Tradies', n), j = (n) => rel_('Jobs', n);
  const F = {
    Tradies: {
      jobs_done: `=ARRAYFORMULA(IF(A2:A="",,COUNTIFS(${J('tradie_id')},A2:A,${J('status')},"confirmed")))`,
      wizz_rating: `=ARRAYFORMULA(IF(A2:A="",,IFERROR(ROUND(SUMIFS(${J('rating')},${J('tradie_id')},A2:A)/COUNTIFS(${J('tradie_id')},A2:A,${J('rating')},">0"),1),"")))`,
      late_count: `=ARRAYFORMULA(IF(A2:A="",,COUNTIFS(${J('tradie_id')},A2:A,${J('late')},TRUE)))`,
      licence_expiring_soon: `=ARRAYFORMULA(IF(A2:A="",,IF(${T('licence_expiry')}="","",IF(${T('licence_expiry')}-TODAY()<=30,"Yes",""))))`,
      insurance_expiring_soon: `=ARRAYFORMULA(IF(A2:A="",,IF(${T('insurance_expiry')}="","",IF(${T('insurance_expiry')}-TODAY()<=30,"Yes",""))))`,
      check_id_link: `=ARRAYFORMULA(IF(((A2:A="")+(${T('docs_ref')}="")+(${T('id_deleted_at')}<>""))>0,"",HYPERLINK(${cfgRef_('admin_url')}&"?ref="&${T('docs_ref')}&"&rec="&A2:A,"Check ID")))`
    },
    Jobs: {
      // Less any return-visit credit, which is what we actually charged the card.
      customer_total: `=ARRAYFORMULA(IF(A2:A="",,IF(${j('call_out')}="","",${j('call_out')}+${j('booking_fee')}-IF(${j('credit')}="",0,${j('credit')}))))`,
      late: `=ARRAYFORMULA(IF(A2:A="",,IF(((${j('arrived_at')}="")+(${j('arrive_by')}=""))>0,"",${j('arrived_at')}>${j('arrive_by')}+${cfgRef_('late_grace_min')}/1440)))`,
      wizz_share: `=ARRAYFORMULA(IF(A2:A="",,IF(${j('call_out')}="","",ROUND(${j('call_out')}*IF(${j('wizz_pct')}="",${cfgRef_('platform_share')},${j('wizz_pct')}/100),2))))`,
      tradie_payout: `=ARRAYFORMULA(IF(A2:A="",,IF(${j('call_out')}="","",IF(${j('late')}=TRUE,0,${j('call_out')}-${j('wizz_share')}))))`,
      confirm_overdue: `=ARRAYFORMULA(IF(A2:A="",,IF((${j('status')}="completed")*(${j('completed_at')}<>"")*(TODAY()-${j('completed_at')}>${cfgRef_('confirm_calendar_days')}),"Yes","")))`
    },
    Offers: {
      tradie_name: `=ARRAYFORMULA(IF(A2:A="",,IFERROR(VLOOKUP(${rel_('Offers', 'tradie_id')},{${colRef_(ss, 'Tradies', 'tradie_id')},${colRef_(ss, 'Tradies', 'business_name')}},2,FALSE),"")))`
    },
    Requests: {
      due_by: '=ARRAYFORMULA(IF(A2:A="",,A2:A+30))',
      days_left: `=ARRAYFORMULA(IF(A2:A="",,IF(${rel_('Requests', 'status')}="closed","",ROUNDDOWN(A2:A+30-NOW(),0))))`
    },
    Incidents: { assess_by: '=ARRAYFORMULA(IF(A2:A="",,A2:A+30))' }
  };
  Object.keys(F).forEach(tab => {
    const sh = ss.getSheetByName(tab), h = headers_(tab);
    Object.keys(F[tab]).forEach(name => {
      const c = h[name];
      sh.getRange(3, c, MAX_ROWS - 2, 1).clearContent();
      sh.getRange(2, c).setFormula(F[tab][name]);
      const fmt = /customer_total|wizz_share|tradie_payout/.test(name) ? '$#,##0.00' : /due_by|assess_by/.test(name) ? 'yyyy-mm-dd' : null;
      if (fmt) sh.getRange(2, c, MAX_ROWS - 1, 1).setNumberFormat(fmt);
    });
  });
  // highlight rows that need attention
  const tr = ss.getSheetByName('Tradies'), th = headers_('Tradies');
  const flagCol = columnLetter_(th.privacy_flag);
  const rules = tr.getConditionalFormatRules().filter(r => false);
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$' + flagCol + '2<>""')
    .setBackground('#F8D7DA').setRanges([tr.getRange(2, th.privacy_flag, MAX_ROWS - 1, 1)]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('Yes').setFontColor('#C00000').setBold(true)
    .setRanges([tr.getRange(2, th.licence_expiring_soon, MAX_ROWS - 1, 2)]).build());
  tr.setConditionalFormatRules(rules);
}

function buildDashboard_(sh) {
  sh.clear();
  const ss = sh.getParent();
  const T = (n) => colRef_(ss, 'Tradies', n), J = (n) => colRef_(ss, 'Jobs', n), R = (n) => colRef_(ss, 'Requests', n);
  const rows = [
    ['InaSec dashboard', null], ['', null], ['Tradies', null],
    ['Applied, waiting for onboarding', `=COUNTIF(${T('status')},"applied")`],
    ['Verifying', `=COUNTIF(${T('status')},"verifying")`],
    ['Active', `=COUNTIF(${T('status')},"active")`],
    ['Online now', `=COUNTIFS(${T('status')},"active",${T('online')},TRUE)`],
    ['Needs review', `=COUNTIF(${T('needs_review')},TRUE)`],
    ['Licence or insurance expiring within 30 days', `=COUNTIF(${T('licence_expiring_soon')},"Yes")+COUNTIF(${T('insurance_expiring_soon')},"Yes")`],
    ['Privacy flags', `=COUNTIF(${T('privacy_flag')},"?*")`],
    ['', null], ['Jobs', null],
    ['Requested today', `=COUNTIF(${J('requested_at')},">="&TODAY())`],
    ['Waiting for offers', `=COUNTIF(${J('status')},"requested")+COUNTIF(${J('status')},"offers")`],
    ['In progress', `=SUM(COUNTIF(${J('status')},{"booked","on_way","close_by","arrived"}))`],
    ['Completed, not yet confirmed', `=COUNTIF(${J('status')},"completed")`],
    ['Confirmation overdue', `=COUNTIF(${J('confirm_overdue')},"Yes")`],
    ['No offers (all time)', `=COUNTIF(${J('status')},"no_offers")`],
    ['Disputed', `=COUNTIF(${J('status')},"disputed")`],
    ['Confirmed jobs (all time)', `=COUNTIF(${J('status')},"confirmed")`],
    ['Late arrivals (all time)', `=COUNTIF(${J('late')},TRUE)`],
    ['Average rating', `=IFERROR(ROUND(AVERAGEIF(${J('rating')},">0"),2),"")`],
    ['Customer payments, confirmed jobs', `=SUMIFS(${J('customer_total')},${J('status')},"confirmed")`],
    ['InaSec share plus booking fees, confirmed jobs', `=SUMIFS(${J('wizz_share')},${J('status')},"confirmed")+SUMIFS(${J('booking_fee')},${J('status')},"confirmed")`],
    ['', null], ['Customers and compliance', null],
    ['Waitlist sign-ups', '=COUNTA(Waitlist!A2:A)'],
    ['Open requests and complaints', `=COUNTA(Requests!A2:A)-COUNTIF(${R('status')},"closed")`],
    ['Requests due within 5 days', `=COUNTIFS(${R('days_left')},"<=5",${R('days_left')},"<>")`],
    ['Open incidents', `=COUNTA(Incidents!A2:A)-COUNTA(${colRef_(ss, 'Incidents', 'closed_at')})`]
  ];
  rows.forEach((r, i) => {
    const a = sh.getRange(i + 1, 1).setValue(r[0]).setFontFamily('Arial');
    if (r[1] === null && r[0]) a.setFontWeight('bold').setFontSize(i === 0 ? 14 : 11);
    if (r[1]) {
      const b = sh.getRange(i + 1, 2).setFormula(r[1]);
      if (/payments|share/.test(r[0])) b.setNumberFormat('$#,##0.00');
    }
  });
  sh.setColumnWidth(1, 380); sh.setColumnWidth(2, 120);
}

function buildReadme_(sh) {
  sh.clear();
  const lines = [
    ['InaSec Ops', 'h'],
    ['The operations database. It replaces the Tradetap Airtable base. The website, the apps, the forms and the Apps Script write here.', ''],
    ['', ''], ['Tabs', 'b'],
    ['Dashboard: the numbers and what needs attention.', ''],
    ['Tradies: one row per application or tradie. Key: tradie_id.', ''],
    ['Jobs: one row per customer request. Key: job_id. tradie_id points at the Tradies tab.', ''],
    ['Offers: one row per tradie offer on a job.', ''],
    ['Fee cards: what each tradie charges for a call-out, one price per arrival band (under 30 min, 30 min to 1 hr, 1 to 3 hrs, later today), and the share InaSec keeps (wizz_pct, e.g. 30). Edit a row and it saves to the app. Blank tradie_id = everyone; blank trade = every repair type. The most specific card wins. Tick switched_off to stop using a card. Changes apply to new offers only.', ''],
    ['Messages: every message between customers and tradies. Neither side sees the other\'s number.', ''],
    ['Payments, Payouts: card payments and tradie payouts, copied from the app every minute. (Quotes is no longer used: repair work is agreed between the customer and the tradie.)', ''],
    ['Working from this sheet: change Tradies > status to approve (active) or pause (suspended) a tradie. Use Jobs > ops_action to hold or release a payout, confirm an arrival nobody could confirm, or cancel and refund a job. Notes save back to the app.', ''],
    ['Tradies approve themselves: a profile goes live the moment the ABN and licence come back clear from the register (Tradies > activated_by says "auto"). Nothing sits in a queue waiting for a person.', ''],
    ['The onboarding call still happens, after they go live rather than before. Record it by putting a date in Tradies > onboarding_call_at, and set their card on the Fee cards tab while you have them: until you do they are on the default prices. Anyone live for 3 days without a call is emailed to ops once.', ''],
    ['Credentials tab: one row per licence, certificate and check. An expired row pauses only the trades that credential covers (Tradies > paused_trades); the account stays active and the tradie renews it in their own app. Use ops_action = checked for the ones no register answers (ARCtick, interstate licences).', ''],
    ['Jobs > arrival_proof: how we know the tradie was there. "unconfirmed" means they arrived without the code on the customer screen, so that call-out payout waits for the customer to confirm or for ops_action = confirm_arrival.', ''],
    ['Waitlist: people outside the launch zone.', ''],
    ['Requests: complaints, cancellation-fee disputes and privacy requests. The public forms write here.', ''],
    ['Incidents: possible data breaches and safety incidents. The internal form writes here.', ''],
    ['Evidence log: the record of compliance checks (see the control register in 04 Compliance).', ''],
    ['Config: prices and rules. The script and the formulas read these, so change them here only.', ''],
    ['Lists: dropdown values.', ''],
    ['Log: what the script did, including errors.', ''],
    ['', ''], ['Rules', 'b'],
    ['1. Never put photo ID, licence or insurance files in this sheet, in Drive or in email. They live in private storage (Vercel Blob, Sydney).', ''],
    ['2. Never record ID numbers. The id_check columns hold the result only.', ''],
    ['3. Grey headers are formula columns. Don\'t type in them or below them.', ''],
    ['4. The script finds columns by header name. Renaming or deleting a header stops the script filling that column. Run InaSec > Set up or repair to put missing columns back.', ''],
    ['5. Every price shown to a customer is the total: call_out plus booking_fee (the customer_total column).', ''],
    ['6. Share this sheet with named people only. Never "anyone with the link".', ''],
    ['', ''], ['Menu: InaSec (top of the sheet)', 'b'],
    ['Set up or repair the sheet: builds or fixes tabs, columns, dropdowns and formulas. Safe to run again; it never deletes data rows.', ''],
    ['Create the forms: makes the complaint, privacy request and incident forms in Drive > InaSec > 05 Forms. Run once.', ''],
    ['Install automations: switches on the scheduled jobs (every 5 and 15 minutes, hourly, daily at 7am). Safe to run again.', ''],
    ['Run self-test: pushes a pretend tradie and job through the whole flow, checks the sums, then deletes the test rows.', '']
  ];
  lines.forEach((l, i) => {
    const r = sh.getRange(i + 1, 1).setValue(l[0]).setFontFamily('Arial');
    if (l[1] === 'h') r.setFontSize(16).setFontWeight('bold');
    if (l[1] === 'b') r.setFontWeight('bold').setFontSize(11);
  });
  sh.setColumnWidth(1, 900);
}

// ---------------------------------------------------------------- data helpers
let HDR_CACHE = {};
let CFG = null;

function sheet_(tab) { return SpreadsheetApp.getActive().getSheetByName(tab); }

function headers_(tab) {
  if (HDR_CACHE[tab]) return HDR_CACHE[tab];
  const sh = sheet_(tab), out = {};
  sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].forEach((h, i) => { if (h) out[String(h)] = i + 1; });
  return (HDR_CACHE[tab] = out);
}

function inputWidth_(tab) {
  const h = headers_(tab), fx = (SCHEMA[tab] && SCHEMA[tab].fx) || [];
  let first = Infinity;
  fx.forEach(n => { if (h[n]) first = Math.min(first, h[n]); });
  return first === Infinity ? sheet_(tab).getLastColumn() : first - 1;
}

function cfg_(key) {
  if (!CFG) {
    CFG = {};
    const sh = sheet_('Config');
    sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 2).getValues().forEach(r => { if (r[0]) CFG[String(r[0])] = r[1]; });
  }
  const v = CFG[key];
  if (v === 'TRUE') return true;
  if (v === 'FALSE') return false;
  return v;
}

function setCfg_(key, value) {
  const sh = sheet_('Config'), r = findRowByKey_(sh, key);
  if (r) sh.getRange(r, 2).setValue(value); else sh.appendRow([key, value, '']);
  CFG = null;
}

function clean_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) v = v.join(', ');
  let s = String(v).trim().slice(0, 2000);
  s = s.replace(/^[=]+/, ''); // never let user text become a formula
  return s;
}

function truthy_(v) { return v === true || /^(true|yes|on|accepted|1)$/i.test(String(v)); }

function nextRow_(sh) {
  const v = sh.getRange(1, 1, sh.getMaxRows(), 1).getValues();
  for (let i = v.length - 1; i >= 0; i--) if (v[i][0] !== '' && v[i][0] !== null) return i + 2;
  return 2;
}

function append_(tab, obj) {
  const sh = sheet_(tab), h = headers_(tab), w = inputWidth_(tab);
  const row = new Array(w).fill('');
  Object.keys(obj).forEach(k => { if (h[k] && h[k] <= w) row[h[k] - 1] = clean_(obj[k]); });
  const r = nextRow_(sh);
  if (r > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 500);
  sh.getRange(r, 1, 1, w).setValues([row]);
  return r;
}

function rows_(tab) {
  const sh = sheet_(tab), h = headers_(tab), last = nextRow_(sh) - 1;
  if (last < 2) return [];
  const names = Object.keys(h), vals = sh.getRange(2, 1, last - 1, sh.getLastColumn()).getValues();
  return vals.map((v, i) => { const o = { _row: i + 2 }; names.forEach(n => { o[n] = v[h[n] - 1]; }); return o; })
    .filter(o => o[SCHEMA[tab].key] !== '');
}

function find_(tab, field, value) {
  return rows_(tab).find(r => String(r[field]).toLowerCase() === String(value).toLowerCase()) || null;
}

function patch_(tab, rowNum, obj) {
  const sh = sheet_(tab), h = headers_(tab), w = inputWidth_(tab);
  Object.keys(obj).forEach(k => {
    if (!h[k]) return;
    if (h[k] > w) throw new Error('Refusing to write formula column ' + tab + '.' + k);
    sh.getRange(rowNum, h[k]).setValue(clean_(obj[k]));
  });
}

function newId_(prefix) {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid());
  for (let i = 0; i < 5; i++) s += abc[(bytes[i] + 256) % abc.length];
  return prefix + s;
}

function sha_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s).map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { HDR_CACHE = {}; return fn(); } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
}

function log_(level, source, message) {
  try {
    const sh = sheet_('Log');
    if (!sh) return;
    append_('Log', { at: new Date(), level: level, source: source, message: String(message).slice(0, 1500) });
    if (sh.getLastRow() > 5000) sh.deleteRows(2, 1000);
  } catch (e) { console.error(e); }
}

function toast_(msg) { try { SpreadsheetApp.getActive().toast(msg, 'InaSec', 8); } catch (e) { console.log(msg); } }

function esc_(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function fmtDate_(d) { return d instanceof Date ? Utilities.formatDate(d, TZ, 'EEE d MMM, h:mm a') : String(d || ''); }

function mail_(to, subject, lines, opts) {
  if (TEST_MODE || !to) return;
  opts = opts || {};
  if (MailApp.getRemainingDailyQuota() < 5) { log_('warn', 'mail', 'Daily email quota nearly used; skipped: ' + subject); return; }
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">' +
    lines.map(l => l.startsWith('<') ? l : '<p>' + esc_(l) + '</p>').join('') + '</div>';
  const o = { htmlBody: html, name: cfg_('from_name') || 'InaSec', replyTo: opts.replyTo || cfg_('reply_to') || undefined };
  const alias = cfg_('from_alias');
  if (alias && GmailApp.getAliases().indexOf(alias) !== -1) o.from = alias;
  GmailApp.sendEmail(to, subject, lines.map(l => l.replace(/<[^>]+>/g, '')).join('\n\n'), o);
}

function ops_(subject, lines) { mail_(cfg_('ops_email'), '[WR ops] ' + subject, lines, { replyTo: cfg_('ops_email') }); }

function table_(rows) {
  return '<table cellpadding="4" style="border-collapse:collapse;font-size:13px">' +
    rows.map(r => '<tr><td style="color:#555;padding-right:12px">' + esc_(r[0]) + '</td><td>' + esc_(r[1]) + '</td></tr>').join('') + '</table>';
}

// ---------------------------------------------------------------- web endpoint
// GET ?job_id=WR-XXXXX&token=... : the customer app polls this for status and offers.
// The token is the one returned by jobRequest; only its hash is stored. Always required for reads.
function doGet(e) {
  const q = (e && e.parameter) || {};
  if (!q.job_id) return json_({ ok: true, service: 'InaSec ops', time: new Date().toISOString() });
  if (appMode_()) return json_({ ok: false, error: 'use_app' });
  try {
    if (!rateOk_({ event: 'jobRead', job_id: q.job_id })) return json_({ ok: false, error: 'rate_limited' });
    const job = find_('Jobs', 'job_id', q.job_id);
    if (!job || !q.token || sha_(String(q.token)) !== job.job_token_hash) return json_({ ok: false, error: 'not_found' });
    const fee = Number(cfg_('booking_fee'));
    const tradies = rows_('Tradies');
    const name = id => { const t = tradies.find(x => x.tradie_id === id); return t ? { tradie_id: id, name: t.first_name || t.business_name,
      business: t.business_name, google_rating: t.google_rating, wizz_rating: t.wizz_rating, jobs_done: t.jobs_done } : { tradie_id: id }; };
    const offers = rows_('Offers').filter(o => o.job_id === job.job_id && (o.status === 'sent' || o.status === 'chosen'))
      .map(o => Object.assign({ offer_ref: o.offer_ref, eta_min: o.eta_min, call_out: o.call_out,
        customer_total: Math.round((Number(o.call_out) + fee) * 100) / 100, status: o.status }, name(o.tradie_id)))
      .sort((a, b) => a.eta_min - b.eta_min).slice(0, Number(cfg_('max_offers')));
    const iso = d => d instanceof Date ? d.toISOString() : '';
    return json_({ ok: true, job_id: job.job_id, status: job.status, offers: offers,
      tradie: job.tradie_id ? name(job.tradie_id) : null, arrive_by: iso(job.arrive_by), booked_at: iso(job.booked_at),
      arrived_at: iso(job.arrived_at), completed_at: iso(job.completed_at),
      cancel: cancelTerms_(job, Date.now()) });
  } catch (err) {
    log_('error', 'doGet', (err && err.stack) || err);
    return json_({ ok: false, error: 'server_error' });
  }
}

function doPost(e) {
  try {
    const raw = e && e.postData ? e.postData.contents : '';
    if (!raw || raw.length > 20000) return json_({ ok: false, error: 'bad_request' });
    const p = JSON.parse(raw);
    if (p._hp) return json_({ ok: true }); // honeypot field filled: a bot. Pretend it worked.
    const h = HANDLERS[p.event];
    if (!h) return json_({ ok: false, error: 'unknown_event' });
    if (appMode_() && p.event !== 'serverAction' && p.event !== 'onboardingBooked') return json_({ ok: false, error: 'use_app', why: 'Jobs and applications now go through the InaSec app.' });
    if (!rateOk_(p)) return json_({ ok: false, error: 'rate_limited' });
    const out = withLock_(() => h(p)) || {};
    return json_(Object.assign({ ok: true }, out));
  } catch (err) {
    log_('error', 'doPost', (err && err.stack) || err);
    return json_({ ok: false, error: 'server_error' });
  }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function rateOk_(p) {
  const cache = CacheService.getScriptCache();
  const limits = { tradieApply: 3, jobRequest: 5, waitlist: 3, onboardingBooked: 5, jobConfirm: 5, jobRead: 240 };
  const who = String(p.customer_mobile || (p.tradie && p.tradie.email) || p.mobile || p.email || p.job_id || p.tradie_id || 'anon').toLowerCase();
  const checks = [['all', 300], [p.event + ':' + who, limits[p.event] || 60]];
  for (let i = 0; i < checks.length; i++) {
    const k = 'rl:' + sha_(checks[i][0]).slice(0, 32), n = Number(cache.get(k) || 0);
    if (n >= checks[i][1]) { log_('warn', 'rate', 'Rate limited: ' + p.event); return false; }
    cache.put(k, String(n + 1), 600);
  }
  return true;
}

const HANDLERS = {
  tradieApply: handleTradieApply_,
  onboardingBooked: handleOnboardingBooked_,
  jobRequest: handleJobRequest_,
  offer: handleOffer_,
  jobStatus: handleJobStatus_,
  jobConfirm: handleJobConfirm_,
  waitlist: handleWaitlist_,
  tradieOnline: handleTradieOnline_,
  serverAction: handleServerAction_
};

// ---------------------------------------------------------------- handlers
function handleTradieApply_(p) {
  const t = p.tradie || {};
  const inputs = SCHEMA.Tradies.cols.map(c => c[0]);
  const blocked = ['tradie_id', 'status', 'verified', 'needs_review', 'id_check', 'id_checked_at', 'id_checked_by',
    'id_deleted_at', 'privacy_flag', 'online', 'stripe_account_id', 'licence_status', 'abn_status', 'abn_entity_name', 'onboarding_call', 'onboarding_rep'];
  const rec = {};
  Object.keys(t).forEach(k => {
    if (/file|image|photo|base64/i.test(k)) return; // documents never come here
    if (inputs.indexOf(k) === -1 || blocked.indexOf(k) !== -1) return;
    rec[k] = t[k];
  });
  ['code_of_conduct', 'on_platform', 'terms'].forEach(k => { rec[k] = truthy_(t[k]); });
  ['licence_expiry', 'insurance_expiry', 'wc_expiry'].forEach(k => { if (rec[k]) rec[k] = parseDate_(rec[k]) || ''; });
  if (!rec.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(rec.email))) return { ok: false, error: 'email_required' };
  if (!rec.mobile) return { ok: false, error: 'mobile_required' };

  // ABN and licence check through the Vercel function, when it's live
  const v = verifyTradie_(rec.abn, rec.licence_number);
  Object.assign(rec, v);

  const existing = find_('Tradies', 'email', rec.email);
  let id;
  if (existing && ['rejected', 'left'].indexOf(String(existing.status)) === -1) {
    id = existing.tradie_id;
    patch_('Tradies', existing._row, rec);
    log_('info', 'tradieApply', 'Updated existing application ' + id);
  } else {
    id = newId_('WR-T-');
    append_('Tradies', Object.assign({ tradie_id: id, applied_at: new Date(), status: 'applied' }, rec));
    log_('info', 'tradieApply', 'New application ' + id);
  }

  ops_('New tradie application: ' + (rec.business_name || rec.first_name), [
    'A tradie applied.',
    table_([['Tradie ID', id], ['Business', rec.business_name], ['Name', (rec.first_name || '') + ' ' + (rec.last_name || '')],
      ['Mobile', rec.mobile], ['Trades', clean_(rec.trades)], ['Postcode', rec.base_postcode], ['ABN check', rec.abn_status],
      ['Licence check', rec.licence_status], ['Needs review', rec.needs_review ? 'Yes' : 'No'],
      ['Documents received', clean_(rec.docs_received) || 'none']]),
    'Documents are in private storage only. Open the ID check screen to review them.'
  ]);
  const book = cfg_('booking_page_url');
  mail_(rec.email, 'Thanks for applying to InaSec', [
    'Hi ' + (rec.first_name || 'there') + ',',
    'Thanks for applying. Your reference is ' + id + '.',
    book ? 'Next step: book your 15-minute onboarding call here: ' + book : 'Next step: we\'ll be in touch to book a 15-minute onboarding call.',
    'On the call we go through your licence, insurance and how jobs work. Please have your licence handy.',
    'The InaSec team'
  ], { replyTo: cfg_('tradies_email') });
  return { tradie_id: id, verified: !!rec.verified, needs_review: !!rec.needs_review };
}

function verifyTradie_(abn, licence) {
  const url = cfg_('verify_api_url');
  if (!url || TEST_MODE) return { abn_status: 'not checked', licence_status: 'not checked', verified: false, needs_review: true };
  try {
    const res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ abn: abn, licence_number: licence }) });
    const j = JSON.parse(res.getContentText());
    const out = {
      abn_status: j.abn ? (j.abn.status || (j.abn.ok ? 'ok' : 'not found')) : 'error',
      abn_entity_name: j.abn && j.abn.name || '',
      licence_status: j.licence ? (j.licence.status || (j.licence.ok ? 'ok' : 'not found')) : 'error',
      verified: !!(j.abn && j.abn.ok && j.licence && j.licence.ok)
    };
    if (j.licence && j.licence.expiry) out.licence_expiry = parseDate_(j.licence.expiry) || '';
    out.needs_review = !out.verified;
    return out;
  } catch (e) {
    log_('warn', 'verifyTradie', String(e));
    return { abn_status: 'check failed', licence_status: 'check failed', verified: false, needs_review: true };
  }
}

function handleOnboardingBooked_(p) {
  const t = p.email && find_('Tradies', 'email', p.email);
  if (!t) return { ok: false, error: 'not_found' };
  const when = parseDate_(p.when);
  if (when) patch_('Tradies', t._row, { onboarding_call: when, status: t.status === 'applied' ? 'verifying' : t.status });
  return {};
}

function handleJobRequest_(p) {
  if (truthy_(cfg_('intake_paused'))) return { ok: false, error: 'paused' };
  const trade = String(p.trade || '');
  if (LISTS.trades.indexOf(trade) === -1) return { ok: false, error: 'bad_trade' };
  const postcode = String(p.postcode || '').trim();
  const zone = String(cfg_('zone_postcodes')).split(/\s*,\s*/);
  if (zone.indexOf(postcode) === -1) {
    append_('Waitlist', { created: new Date(), mobile: p.customer_mobile, postcode: postcode, trade: trade });
    return { ok: false, error: 'outside_zone' };
  }
  const when = LISTS.when.indexOf(p.when) !== -1 ? p.when : 'now';
  const hour = Number(Utilities.formatDate(new Date(), TZ, 'H'));
  if (when === 'now' && (hour < Number(cfg_('open_hour')) || hour >= Number(cfg_('close_hour')))) return { ok: false, error: 'closed' };
  if (!p.customer_mobile) return { ok: false, error: 'mobile_required' };

  const id = newId_('WR-'), token = Utilities.getUuid();
  append_('Jobs', {
    job_id: id, requested_at: new Date(), status: 'requested', trade: trade, issue: p.issue, description: p.description,
    when: when, address: p.address, postcode: postcode, access: p.access, customer_name: p.customer_name,
    customer_mobile: p.customer_mobile, customer_email: p.customer_email, booking_fee: Number(cfg_('booking_fee')),
    job_token_hash: sha_(token)
  });
  const eligible = rows_('Tradies').filter(t => t.status === 'active' && t.online === true &&
    String(t.trades).split(/\s*,\s*/).indexOf(trade) !== -1);
  log_('info', 'jobRequest', id + ': ' + eligible.length + ' eligible tradies online');
  ops_('New job ' + id + ': ' + trade + ' in ' + postcode, [
    table_([['Job', id], ['Trade', trade], ['Problem', p.issue], ['When', when], ['Postcode', postcode],
      ['Tradies online for this trade', String(eligible.length)]]),
    eligible.length ? '<p>Online tradies:</p>' + table_(eligible.map(t => [t.business_name || t.first_name, t.mobile])) :
      'No tradies are online for this trade. Call the customer if no offers arrive within ' + cfg_('no_tradie_min') + ' minutes.'
  ]);
  return { job_id: id, job_token: token, booking_fee: Number(cfg_('booking_fee')), eligible: eligible.length };
}

function tierFor_(eta) {
  for (let i = 1; i <= 4; i++) if (Number(eta) <= Number(cfg_('tier' + i + '_max_min'))) return Number(cfg_('tier' + i + '_price'));
  return null;
}

function handleOffer_(p) {
  const job = find_('Jobs', 'job_id', p.job_id);
  const tradie = find_('Tradies', 'tradie_id', p.tradie_id);
  if (!job || !tradie) return { ok: false, error: 'not_found' };
  if (p.withdrawn) {
    const o = rows_('Offers').find(r => r.job_id === job.job_id && r.tradie_id === tradie.tradie_id && r.status === 'sent');
    if (o) patch_('Offers', o._row, { status: 'withdrawn' });
    return {};
  }
  if (['requested', 'offers'].indexOf(job.status) === -1) return { ok: false, error: 'job_closed' };
  if (tradie.status !== 'active') return { ok: false, error: 'tradie_not_active' };
  if (new Date() - new Date(job.requested_at) > Number(cfg_('no_tradie_min')) * 60000) return { ok: false, error: 'window_closed' };
  const callOut = tierFor_(p.eta_min);
  if (callOut === null) return { ok: false, error: 'eta_too_long' };
  const open = rows_('Offers').filter(r => r.job_id === job.job_id && r.status === 'sent');
  if (open.some(r => r.tradie_id === tradie.tradie_id)) return { ok: false, error: 'already_offered' };
  if (open.length >= Number(cfg_('max_offers'))) return { ok: false, error: 'enough_offers' };
  const ref = newId_('O-');
  append_('Offers', { offer_ref: ref, sent_at: new Date(), job_id: job.job_id, tradie_id: tradie.tradie_id,
    eta_min: Number(p.eta_min), call_out: callOut, licence_number: tradie.licence_number, status: 'sent' });
  if (job.status === 'requested') patch_('Jobs', job._row, { status: 'offers' });
  return { offer_ref: ref, call_out: callOut, customer_total: Math.round((callOut + Number(cfg_('booking_fee'))) * 100) / 100 };
}

function cancelTerms_(job, now) {
  const st = job.status, grace = Number(cfg_('late_grace_min')) * 60000;
  const arriveBy = job.arrive_by ? new Date(job.arrive_by).getTime() : 0;
  const bookedAt = job.booked_at ? new Date(job.booked_at).getTime() : 0;
  if (['requested', 'offers', 'no_offers'].indexOf(st) !== -1) return { fee: 0, why: "You haven't booked anyone yet." };
  if (['arrived', 'completed', 'confirmed'].indexOf(st) !== -1) return { fee: null, why: 'Your tradie is already there, so the call-out is payable.' };
  if (arriveBy && now > arriveBy + grace) return { fee: 0, why: 'Your tradie is running more than ' + cfg_('late_grace_min') + ' minutes late.' };
  if (bookedAt && now - bookedAt <= Number(cfg_('free_cancel_min')) * 60000) return { fee: 0, why: 'You booked less than ' + cfg_('free_cancel_min') + ' minutes ago.' };
  if (st === 'booked') return { fee: 0, why: "Your tradie hasn't set off yet." };
  return { fee: Number(cfg_('cancel_fee')), why: 'Your tradie is already on the way.' };
}

function tokenOk_(job, p) {
  if (!truthy_(cfg_('require_job_token'))) return true;
  return !!p.job_token && sha_(String(p.job_token)) === job.job_token_hash;
}

function handleJobStatus_(p) {
  const job = find_('Jobs', 'job_id', p.job_id);
  if (!job) return { ok: false, error: 'not_found' };
  if (['confirmed', 'cancelled'].indexOf(job.status) !== -1) return { ok: false, error: 'job_closed' };
  const st = String(p.status), now = new Date(), set = { status: st };
  const customerEvents = ['booked', 'cancelled', 'disputed'];
  if (customerEvents.indexOf(st) !== -1 && !tokenOk_(job, p)) return { ok: false, error: 'not_allowed' };
  if (customerEvents.indexOf(st) === -1 && p.tradie_id && job.tradie_id && p.tradie_id !== job.tradie_id) return { ok: false, error: 'not_your_job' };

  switch (st) {
    case 'booked': {
      const offers = rows_('Offers').filter(r => r.job_id === job.job_id);
      const chosen = offers.find(r => r.offer_ref === p.offer_ref && r.status === 'sent');
      if (!chosen) return { ok: false, error: 'offer_not_available' };
      offers.forEach(o => { if (o.status === 'sent') patch_('Offers', o._row, { status: o.offer_ref === chosen.offer_ref ? 'chosen' : 'not_chosen' }); });
      Object.assign(set, { tradie_id: chosen.tradie_id, offer_ref: chosen.offer_ref, call_out: chosen.call_out,
        booked_at: now, arrive_by: new Date(now.getTime() + Number(chosen.eta_min) * 60000) });
      break;
    }
    case 'on_way': case 'close_by': break;
    case 'arrived': set.arrived_at = now; break;
    case 'completed': set.completed_at = now; set.payout_status = 'waiting_confirmation'; break;
    case 'cancelled': {
      const terms = cancelTerms_(job, now.getTime());
      if (terms.fee === null) return { ok: false, error: 'cannot_cancel', why: terms.why };
      Object.assign(set, { cancelled_at: now, cancel_fee: terms.fee, cancel_reason: terms.why });
      break;
    }
    case 'handed_back': {
      const offers = rows_('Offers').filter(r => r.job_id === job.job_id);
      offers.forEach(o => {
        if (o.offer_ref === job.offer_ref) patch_('Offers', o._row, { status: 'withdrawn' });
        else if (o.status === 'not_chosen') patch_('Offers', o._row, { status: 'sent' });
      });
      Object.assign(set, { status: 'offers', tradie_id: '', offer_ref: '', call_out: '', arrive_by: '', booked_at: '' });
      ops_('Job ' + job.job_id + ' handed back by the tradie', ['The customer can choose another offer. Check they are looked after.']);
      break;
    }
    case 'disputed': case 'no_access':
      set.problem = clean_((job.problem ? job.problem + ' | ' : '') + fmtDate_(now) + ' ' + st + (p.note ? ': ' + p.note : ''));
      ops_('Job ' + job.job_id + ': ' + st, [table_([['Job', job.job_id], ['Customer', job.customer_name], ['Mobile', job.customer_mobile],
        ['Tradie', job.tradie_id], ['Note', p.note || '']])]);
      break;
    default: return { ok: false, error: 'bad_status' };
  }
  patch_('Jobs', job._row, set);
  return st === 'cancelled' ? { cancel_fee: set.cancel_fee, why: set.cancel_reason } : {};
}

function handleJobConfirm_(p) {
  const job = find_('Jobs', 'job_id', p.job_id);
  if (!job) return { ok: false, error: 'not_found' };
  if (job.status !== 'completed') return { ok: false, error: 'not_completed' };
  if (!tokenOk_(job, p)) return { ok: false, error: 'not_allowed' };
  const rating = Math.max(1, Math.min(5, Math.round(Number(p.rating) || 0))) || '';
  const late = job.arrived_at && job.arrive_by &&
    new Date(job.arrived_at).getTime() > new Date(job.arrive_by).getTime() + Number(cfg_('late_grace_min')) * 60000;
  patch_('Jobs', job._row, { status: 'confirmed', confirmed_at: new Date(), rating: rating, review: p.review || '',
    payout_status: late ? 'forfeited' : 'scheduled' });
  ops_('Payout due: job ' + job.job_id, [
    table_([['Job', job.job_id], ['Tradie', job.tradie_id], ['Call-out', job.call_out], ['Late', late ? 'Yes, payout forfeited' : 'No'],
      ['Rating', rating]]),
    late ? 'No payout: the tradie arrived late.' : 'Pay out the tradie share within 1 to 3 business days (Stripe Connect).'
  ]);
  return {};
}

function handleWaitlist_(p) {
  if (!p.mobile) return { ok: false, error: 'mobile_required' };
  append_('Waitlist', { created: new Date(), mobile: p.mobile, postcode: p.postcode, trade: p.trade });
  return {};
}

function handleTradieOnline_(p) {
  const t = find_('Tradies', 'tradie_id', p.tradie_id);
  if (!t) return { ok: false, error: 'not_found' };
  if (p.online && t.status !== 'active') return { ok: false, error: 'tradie_not_active' };
  patch_('Tradies', t._row, { online: !!p.online });
  return {};
}

// Calls from the Vercel functions (ID check screen and the daily ID purge). They carry a shared secret that
// lives only in Script properties (OPS_SHARED_SECRET) and in Vercel's environment variables.
function handleServerAction_(p) {
  const secret = PropertiesService.getScriptProperties().getProperty('OPS_SHARED_SECRET');
  if (!secret || secret.length < 32 || sha_(String(p.secret || '')) !== sha_(secret)) {
    log_('warn', 'serverAction', 'Rejected: bad secret');
    return { ok: false, error: 'not_allowed' };
  }
  if (p.action === 'getTradie') {
    const t = find_('Tradies', 'tradie_id', p.tradie_id);
    return t ? { tradie_id: t.tradie_id, docs_ref: t.docs_ref, id_check: t.id_check } : { ok: false, error: 'not_found' };
  }
  if (p.action === 'idCheck') {
    const t = find_('Tradies', 'tradie_id', p.tradie_id);
    if (!t) return { ok: false, error: 'not_found' };
    if (String(t.docs_ref) !== String(p.docs_ref)) return { ok: false, error: 'ref_mismatch' };
    if (['Passed', 'Failed'].indexOf(p.result) === -1) return { ok: false, error: 'bad_result' };
    const now = new Date();
    patch_('Tradies', t._row, { id_check: p.result, id_checked_at: now, id_checked_by: p.checked_by, id_deleted_at: now,
      id_check_note: String(p.note || '').slice(0, 500) });
    log_('info', 'idCheck', t.tradie_id + ' ' + p.result + ' by ' + p.checked_by);
    return {};
  }
  if (p.action === 'idPurged') {
    const t = find_('Tradies', 'docs_ref', p.docs_ref);
    if (!t) return { ok: false, error: 'not_found' };
    patch_('Tradies', t._row, { id_deleted_at: new Date(), id_check: t.id_check || 'Expired' });
    log_('info', 'idPurged', t.tradie_id);
    return {};
  }
  return { ok: false, error: 'bad_action' };
}

function parseDate_(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); // dd/mm/yyyy
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------- scheduled jobs
function every5Minutes() { withLock_(noOffersCheck_); }

function noOffersCheck_() {
  if (appMode_()) return; // the app closes stale requests itself (ops/tick) and alerts through syncFromApp
  const limit = Number(cfg_('no_tradie_min')) * 60000, now = Date.now();
  const offers = rows_('Offers');
  rows_('Jobs').filter(j => (j.status === 'requested' || j.status === 'offers') && now - new Date(j.requested_at).getTime() > limit)
    .forEach(j => {
      const n = offers.filter(o => o.job_id === j.job_id && o.status === 'sent').length;
      if (n > 0) return;
      patch_('Jobs', j._row, { status: 'no_offers' });
      ops_('No offers for job ' + j.job_id, ['Call the customer now and release any card hold.',
        table_([['Customer', j.customer_name], ['Mobile', j.customer_mobile], ['Trade', j.trade], ['Postcode', j.postcode]])]);
      log_('info', 'noOffers', j.job_id);
    });
}

function syncOnboardingBookings() {
  const id = cfg_('booking_calendar_id') || 'primary';
  const cal = id === 'primary' ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(id);
  if (!cal) { log_('error', 'syncOnboarding', 'Calendar not found: ' + id); return; }
  const kw = String(cfg_('onboarding_event_keyword') || 'Onboarding').toLowerCase();
  const now = new Date(), events = cal.getEvents(new Date(now.getTime() - 86400000), new Date(now.getTime() + 30 * 86400000));
  withLock_(() => {
    const tradies = rows_('Tradies');
    events.filter(e => e.getTitle().toLowerCase().indexOf(kw) !== -1).forEach(e => {
      e.getGuestList().forEach(g => {
        const t = tradies.find(x => String(x.email).toLowerCase() === g.getEmail().toLowerCase());
        if (!t) return;
        const start = e.getStartTime();
        if (t.onboarding_call instanceof Date && t.onboarding_call.getTime() === start.getTime()) return;
        patch_('Tradies', t._row, { onboarding_call: start, onboarding_rep: (e.getCreators()[0] || cal.getName()),
          status: t.status === 'applied' ? 'verifying' : t.status });
        log_('info', 'syncOnboarding', t.tradie_id + ' booked ' + fmtDate_(start));
      });
    });
  });
}

function hourly() { stormWatch_(); }

function stormWatch_() {
  const url = cfg_('storm_feed_url');
  if (!url) return;
  try {
    const xml = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0 InaSec' } }).getContentText();
    const kws = String(cfg_('storm_keywords')).split(/\s*,\s*/).filter(String);
    const titles = (xml.match(/<title>([^<]+)<\/title>/g) || []).map(t => t.replace(/<\/?title>/g, ''));
    const hits = titles.filter(t => kws.some(k => t.toLowerCase().indexOf(k.toLowerCase()) !== -1) && /sydney|metropolitan/i.test(t));
    if (!hits.length) return;
    const key = 'storm:' + sha_(hits.join('|')).slice(0, 20), cache = CacheService.getScriptCache();
    if (cache.get(key)) return;
    cache.put(key, '1', 21600);
    ops_('Storm warning for Sydney', ['Expect more jobs. Ask tradies to go online.', '<ul>' + hits.map(h => '<li>' + esc_(h) + '</li>').join('') + '</ul>']);
    log_('info', 'stormWatch', hits.join(' | '));
  } catch (e) { log_('warn', 'stormWatch', String(e)); }
}

function dailyJobs() {
  const today = new Date();
  withLock_(() => {
    chaseOnboarding_();
    onboardingReminders_();
    expiryChecks_();
    privacyMonitor_(false);
  });
  dailyDigest_();
  periodicReminders_(today);
}

function daysSince_(d) { return d ? (Date.now() - new Date(d).getTime()) / 86400000 : Infinity; }

function chaseOnboarding_() {
  const book = cfg_('booking_page_url');
  rows_('Tradies').filter(t => (t.status === 'applied' || t.status === 'verifying') && !t.onboarding_call).forEach(t => {
    const age = daysSince_(t.applied_at);
    if (age >= 2 && age < 7 && daysSince_(t.last_chased_at) >= 3 && book) {
      mail_(t.email, 'Book your InaSec onboarding call', ['Hi ' + (t.first_name || 'there') + ',',
        'You applied to InaSec but haven\'t booked your 15-minute onboarding call yet. It\'s the last step before you can take jobs.',
        'Book a time here: ' + book, 'The InaSec team'], { replyTo: cfg_('tradies_email') });
      patch_('Tradies', t._row, { last_chased_at: new Date() });
    } else if (age >= 7 && age < 8) {
      ops_('Call ' + (t.business_name || t.first_name) + ': no onboarding call booked after 7 days',
        [table_([['Tradie', t.tradie_id], ['Mobile', t.mobile], ['Applied', fmtDate_(t.applied_at)]])]);
    }
  });
}

function onboardingReminders_() {
  const tomorrow = Utilities.formatDate(new Date(Date.now() + 86400000), TZ, 'yyyy-MM-dd');
  rows_('Tradies').filter(t => t.onboarding_call instanceof Date &&
    Utilities.formatDate(t.onboarding_call, TZ, 'yyyy-MM-dd') === tomorrow).forEach(t => {
    mail_(t.email, 'Reminder: your InaSec onboarding call tomorrow', ['Hi ' + (t.first_name || 'there') + ',',
      'Your onboarding call is ' + fmtDate_(t.onboarding_call) + '. It takes about 15 minutes. Please have your licence handy.',
      'Need a different time? Reply to this email.', 'The InaSec team'], { replyTo: cfg_('tradies_email') });
  });
}

function expiryChecks_() {
  const fields = [['licence_expiry', 'licence'], ['insurance_expiry', 'public liability insurance'], ['wc_expiry', 'workers compensation']];
  rows_('Tradies').filter(t => t.status === 'active').forEach(t => {
    fields.forEach(([f, label]) => {
      if (f === 'wc_expiry' && t.team_size === 'Just me') return;
      if (!(t[f] instanceof Date)) return;
      const left = Math.ceil((t[f].getTime() - Date.now()) / 86400000);
      if (left < 0) {
        patch_('Tradies', t._row, { status: 'suspended', online: false,
          notes: clean_((t.notes ? t.notes + ' | ' : '') + Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd') + ' suspended: ' + label + ' expired') });
        mail_(t.email, 'Your InaSec account is paused', ['Hi ' + (t.first_name || 'there') + ',',
          'Your ' + label + ' expired on ' + Utilities.formatDate(t[f], TZ, 'd MMM yyyy') + ', so we\'ve paused job offers.',
          'Reply with your renewal details and we\'ll switch you back on.', 'The InaSec team'], { replyTo: cfg_('tradies_email') });
        ops_('Suspended ' + t.tradie_id + ': ' + label + ' expired', [table_([['Business', t.business_name], ['Mobile', t.mobile]])]);
      } else if ([30, 14, 7, 1].indexOf(left) !== -1) {
        mail_(t.email, 'Your ' + label + ' expires in ' + left + ' day' + (left === 1 ? '' : 's'), ['Hi ' + (t.first_name || 'there') + ',',
          'Your ' + label + ' expires on ' + Utilities.formatDate(t[f], TZ, 'd MMM yyyy') + '. Send us your renewal before then to keep getting jobs.',
          'The InaSec team'], { replyTo: cfg_('tradies_email') });
      }
    });
  });
}

function privacyMonitorManual() { withLock_(() => privacyMonitor_(true)); toast_('Privacy monitor finished. See the privacy_flag column.'); }

function privacyMonitor_(always) {
  const warn = Number(cfg_('id_check_warn_days')), max = Number(cfg_('id_max_days'));
  let flagged = [];
  rows_('Tradies').forEach(t => {
    const f = [], hasId = /\bid\b/i.test(String(t.docs_received));
    if (hasId && !t.id_check && daysSince_(t.applied_at) > max) f.push('ID older than ' + max + ' days with no check: confirm the purge ran');
    else if (hasId && !t.id_check && daysSince_(t.applied_at) > warn) f.push('ID waiting more than ' + warn + ' days for a check');
    if (['Passed', 'Failed', 'Expired'].indexOf(String(t.id_check)) !== -1 && !t.id_deleted_at) f.push('ID result recorded but id_deleted_at is blank');
    if (/\d{6,}/.test(String(t.id_check_note).replace(/\s/g, ''))) f.push('Possible ID number in id_check_note');
    const flag = f.join('; ');
    if (flag !== String(t.privacy_flag)) patch_('Tradies', t._row, { privacy_flag: flag });
    if (flag) flagged.push([t.tradie_id + ' ' + (t.business_name || ''), flag]);
  });
  const monday = Utilities.formatDate(new Date(), TZ, 'u') === '1';
  if (flagged.length) ops_('Privacy monitor: ' + flagged.length + ' record(s) need attention', [table_(flagged),
    'Fix each one, then the flag clears on the next run. Controls D2, D3, D5 and D8.']);
  if (monday || always) append_('Evidence log', { date: new Date(), control_id: 'D2/D5', check: 'Automated privacy monitor',
    result: flagged.length ? flagged.length + ' flag(s) emailed to ops' : 'Clean', done_by: 'Apps Script' });
}

function businessDaysSince_(d) {
  let n = 0;
  const x = new Date(d), end = new Date();
  x.setHours(0, 0, 0, 0);
  while (x < end) { x.setDate(x.getDate() + 1); const w = x.getDay(); if (w !== 0 && w !== 6 && x <= end) n++; }
  return n;
}

function dailyDigest_() {
  const T = rows_('Tradies'), J = rows_('Jobs'), R = rows_('Requests'), I = rows_('Incidents');
  const toChase = J.filter(j => j.status === 'completed' && j.completed_at).map(j => [j, businessDaysSince_(j.completed_at)]);
  const chaseToday = toChase.filter(x => [1, 3, 10].indexOf(x[1]) !== -1);
  chaseToday.forEach(([j, d]) => {
    if (j.customer_email) mail_(j.customer_email, 'Is your job done? Please confirm', ['Hi ' + (j.customer_name || 'there') + ',',
      'Your tradie marked job ' + j.job_id + ' as finished. Please open the InaSec app and confirm, or tell us if something is wrong.',
      'The InaSec team']);
  });
  const sections = [];
  const add = (title, rows) => { if (rows.length) sections.push('<h3>' + esc_(title) + '</h3>' + table_(rows)); };
  add('Tradies needing review', T.filter(t => t.needs_review === true && ['applied', 'verifying'].indexOf(t.status) !== -1)
    .map(t => [t.tradie_id + ' ' + (t.business_name || ''), t.mobile]));
  add('Onboarding calls today', T.filter(t => t.onboarding_call instanceof Date &&
    Utilities.formatDate(t.onboarding_call, TZ, 'yyyy-MM-dd') === Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'))
    .map(t => [fmtDate_(t.onboarding_call), (t.business_name || t.first_name) + ', ' + t.mobile]));
  add('Customers to text about confirming (no email on file)', chaseToday.filter(x => !x[0].customer_email)
    .map(([j, d]) => [j.job_id + ' (' + d + ' business days)', j.customer_name + ', ' + j.customer_mobile]));
  add('Confirmation over ' + cfg_('confirm_business_days') + ' business days: check before closing the account',
    toChase.filter(x => x[1] >= Number(cfg_('confirm_business_days'))).map(([j, d]) => [j.job_id, d + ' business days']));
  add('Jobs with no offers in the last day', J.filter(j => j.status === 'no_offers' && daysSince_(j.requested_at) <= 1)
    .map(j => [j.job_id + ' ' + j.trade, j.customer_name + ', ' + j.customer_mobile]));
  add('Requests due within 5 days', R.filter(r => r.status !== 'closed' && daysSince_(r.received_at) >= 25)
    .map(r => [r.type + ' from ' + r.name, 'received ' + fmtDate_(r.received_at)]));
  add('Open incidents', I.filter(i => !i.closed_at).map(i => [fmtDate_(i.reported_at), String(i.what_happened).slice(0, 120)]));
  const head = table_([['Active tradies', T.filter(t => t.status === 'active').length],
    ['Applications waiting', T.filter(t => t.status === 'applied').length],
    ['Jobs yesterday', J.filter(j => daysSince_(j.requested_at) <= 1).length],
    ['Waiting for confirmation', toChase.length]]);
  ops_('Daily summary ' + Utilities.formatDate(new Date(), TZ, 'EEE d MMM'), [head].concat(sections.length ? sections : ['Nothing needs attention today.']));
}

function periodicReminders_(d) {
  const day = d.getDate(), month = d.getMonth() + 1;
  if (day !== 1) return;
  const list = ['P4: compare 10 Stripe charges with the Jobs tab (tier, total, cancellation fee). Log it in the Evidence log.',
    'Check last month\'s Vercel cron runs (ID purge) succeeded.'];
  if ([1, 4, 7, 10].indexOf(month) !== -1) {
    list.push('C3: review cancelled jobs. Is the $' + cfg_('cancel_fee') + ' fee still a fair estimate of the tradie\'s loss?');
    list.push('D6: access review. Remove leavers from the sheet, Drive, groups and admin keys. Rotate keys.');
    list.push('D8: retention review. Delete unsuccessful applications over 12 months, job photos over 12 months.');
  }
  if (month === 10) list.push('Yearly: policy review (D10), breach dry run (D9), re-read the unfair contract terms review.');
  ops_('Compliance checks due this month', ['<ul>' + list.map(l => '<li>' + esc_(l) + '</li>').join('') + '</ul>',
    'Log each one on the Evidence log tab when it\'s done.']);
}


// ---------------------------------------------------------------- app sync (production back end)
// The app (Vercel + Neon) is the source of truth. This sheet is its mirror and the ops console.
function appMode_() { return !!String(cfg_('app_api_url') || '').trim(); }

function appCall_(method, path, body) {
  const secret = PropertiesService.getScriptProperties().getProperty('OPS_SHARED_SECRET');
  if (!secret) throw new Error('Script property OPS_SHARED_SECRET is missing');
  const url = String(cfg_('app_api_url')).trim().replace(/\/$/, '') + '/' + path;
  const r = UrlFetchApp.fetch(url, { method: method, contentType: 'application/json', payload: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: 'Bearer ' + secret }, muteHttpExceptions: true, followRedirects: true });
  let j = {};
  try { j = JSON.parse(r.getContentText()); } catch (e) { /* not JSON */ }
  if (r.getResponseCode() !== 200) throw new Error(j.message || j.error || ('HTTP ' + r.getResponseCode()));
  return j;
}

function syncFromApp() {
  if (!appMode_()) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  const props = PropertiesService.getScriptProperties();
  try {
    HDR_CACHE = {}; CFG = null;
    let since = props.getProperty('APP_SYNC_CURSOR') || '';
    for (let page = 0; page < 5; page++) {
      const out = appCall_('get', 'ops/export?since=' + encodeURIComponent(since));
      Object.keys(out.tables || {}).forEach(tab => { if (SCHEMA[tab] && out.tables[tab].length) upsertRows_(tab, out.tables[tab]); });
      (out.alerts || []).forEach(alertOps_);
      since = out.cursor || since;
      props.setProperty('APP_SYNC_CURSOR', since);
      if (!out.more) break;
    }
    props.setProperty('APP_SYNC_OK_AT', new Date().toISOString());
    props.deleteProperty('APP_SYNC_FAILS');
  } catch (e) {
    const fails = Number(props.getProperty('APP_SYNC_FAILS') || 0) + 1;
    props.setProperty('APP_SYNC_FAILS', String(fails));
    log_('error', 'syncFromApp', e.message);
    if (fails === 10) ops_('The Ops sheet can\'t reach the app', ['syncFromApp has failed 10 times in a row: ' + e.message,
      'Check Config > app_api_url, the OPS_SHARED_SECRET script property (same value as in Vercel), and that the site is up.']);
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function resyncAllFromApp() {
  PropertiesService.getScriptProperties().deleteProperty('APP_SYNC_CURSOR');
  syncFromApp();
  toast_('Re-synced from the app.');
}

function keyOf_(v) {
  if (v instanceof Date) return v.toISOString();
  const s = String(v === null || v === undefined ? '' : v).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) { const d = new Date(s); if (!isNaN(d.getTime())) return d.toISOString(); }
  return s;
}

function toCell_(v, kind) {
  if (v === null || v === undefined || v === '') return '';
  if (kind === 'dt' || kind === 'd') { const d = new Date(v); return isNaN(d.getTime()) ? '' : d; }
  if (kind === 'b') return v === true || v === 'true' || v === 1;
  if (kind === 'n' || kind === 'cur') { const n = Number(v); return isNaN(n) ? '' : n; }
  return clean_(v);
}

// Insert or update rows by the tab's key. Only input columns are written; formula columns and
// sheet-only columns (id_check, onboarding_call, privacy_flag...) keep what's there.
function upsertRows_(tab, rows) {
  const sh = sheet_(tab), h = headers_(tab), w = inputWidth_(tab), spec = SCHEMA[tab];
  const kinds = {};
  spec.cols.forEach(c => { kinds[c[0]] = c[1]; });
  const last = nextRow_(sh) - 1;
  const data = last >= 2 ? sh.getRange(2, 1, last - 1, w).getValues() : [];
  const keyCol = h[spec.key] - 1, index = {};
  data.forEach((r, i) => { const k = keyOf_(r[keyCol]); if (k) index[k] = i; });
  let lo = Infinity, hi = -1;
  rows.forEach(obj => {
    const k = keyOf_(obj[spec.key]);
    if (!k) return;
    let i = index[k];
    if (i === undefined) { i = data.length; data.push(new Array(w).fill('')); index[k] = i; }
    Object.keys(obj).forEach(name => { const c = h[name]; if (c && c <= w) data[i][c - 1] = toCell_(obj[name], kinds[name]); });
    lo = Math.min(lo, i); hi = Math.max(hi, i);
  });
  if (hi < 0) return;
  if (data.length + 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), data.length + 500 - sh.getMaxRows());
  sh.getRange(2 + lo, 1, hi - lo + 1, w).setValues(data.slice(lo, hi + 1));
}

const ALERT_TITLES = {
  tradie_applied: 'New tradie application', tradie_docs: 'Tradie uploaded documents',
  no_tradie_online: 'URGENT: job request and no tradie online', no_offers: 'No offers: call the customer',
  handed_back: 'A tradie handed a job back', no_access: 'Tradie at the door and can\'t get in', no_access_complete: 'Job finished as no-access',
  problem_reported: 'Customer reported a problem (payout held)', payout_failed: 'Payout to a tradie failed', bank_dispute: 'Bank dispute (chargeback) opened'
};

function alertOps_(a) {
  const title = ALERT_TITLES[a.kind];
  if (!title) return;
  const cache = CacheService.getScriptCache(), k = 'al:' + sha_(a.kind + '|' + a.job_id + '|' + a.tradie_id + '|' + a.at).slice(0, 40);
  if (cache.get(k)) return;
  cache.put(k, '1', 21600);
  const rows = [['When', fmtDate_(new Date(a.at))]];
  if (a.job_id) {
    const j = find_('Jobs', 'job_id', a.job_id);
    rows.push(['Job', a.job_id]);
    if (j) rows.push(['Customer', j.customer_name], ['Mobile', j.customer_mobile], ['Trade', j.trade], ['Issue', j.issue], ['Address', j.address]);
  }
  if (a.tradie_id) {
    const t = find_('Tradies', 'tradie_id', a.tradie_id);
    rows.push(['Tradie', a.tradie_id]);
    if (t) rows.push(['Tradie name', (t.first_name || '') + ' ' + (t.last_name || '') + ', ' + (t.business_name || '')], ['Tradie mobile', t.mobile]);
  }
  Object.keys(a.detail || {}).forEach(key => rows.push([key, typeof a.detail[key] === 'object' ? JSON.stringify(a.detail[key]) : a.detail[key]]));
  ops_(title + (a.job_id ? ' (' + a.job_id + ')' : ''), [table_(rows)]);
}

// Edits ops make in the sheet go back to the app (installable onEdit trigger, created by installTriggers).
function onOpsEdit(e) {
  if (!e || !e.range || !appMode_()) return;
  const r = e.range, sh = r.getSheet(), tab = sh.getName();
  if (['Tradies', 'Jobs', 'Fee cards', 'Credentials'].indexOf(tab) === -1 || r.getNumRows() !== 1 || r.getNumColumns() !== 1 || r.getRow() < 2) return;
  HDR_CACHE = {};
  const h = headers_(tab), col = r.getColumn(), name = Object.keys(h).find(n => h[n] === col), row = r.getRow();
  const cell = k => sh.getRange(row, h[k]).getValue();
  let body = null;
  if (tab === 'Fee cards') {
    if (['fee_card_id', 'business_name', 'updated_by', 'updated_at'].indexOf(name) !== -1) return;
    // Save once all four prices and the share are filled in.
    const need = ['fast_30min', 'within_1hr', 'within_3hr', 'later_today', 'wizz_pct'];
    if (need.some(k => cell(k) === '')) { toast_('Fee card: fill in ' + need.join(', ') + ' and it will save.'); return; }
    body = { action: 'fee_card_save', fee_card_id: String(cell('fee_card_id') || ''), tradie_id: String(cell('tradie_id') || '').trim(),
      trade: String(cell('trade') || '').trim(), fast_30min: cell('fast_30min'), within_1hr: cell('within_1hr'),
      within_3hr: cell('within_3hr'), later_today: cell('later_today'),
      wizz_pct: cell('wizz_pct'), active: cell('switched_off') !== true, note: String(cell('note') || '') };
  } else if (tab === 'Credentials') {
    // "checked" and "rejected" record a human verification of one credential; "recheck tradie" asks the app to
    // run the registers again and reconsider activation, which is the "nothing has happened and I don't know
    // why" button. Either way the app re-assesses, so a tradie waiting on exactly this goes live at once.
    if (name !== 'ops_action' || !e.value) return;
    const credId = cell('credential_id'), tradieId = cell('tradie_id');
    if (e.value === 'recheck tradie') {
      if (!tradieId) return;
      body = { action: 'tradie_recheck', tradie_id: tradieId };
    } else {
      if (!credId) return;
      body = { action: 'credential_check', credential_id: credId, result: e.value === 'checked' ? 'pass' : 'fail',
        note: String(cell('notes') || '') };
    }
  } else if (tab === 'Tradies') {
    const id = cell('tradie_id');
    if (!id) return;
    if (name === 'status') body = { action: 'tradie_status', tradie_id: id, status: String(e.value || '') };
    if (name === 'notes') body = { action: 'tradie_notes', tradie_id: id, notes: String(r.getValue() || '') };
    if (name === 'google_rating' || name === 'google_count') body = { action: 'tradie_google', tradie_id: id, google_rating: cell('google_rating'), google_count: cell('google_count') };
    // Type a date (or anything) into onboarding_call_at to record that the call happened. Clearing the cell
    // does nothing, so an accidental delete can't un-record a call.
    if (name === 'onboarding_call_at' && e.value) body = { action: 'tradie_call_done', tradie_id: id, at: cell('onboarding_call_at') };
  } else {
    const id = cell('job_id');
    if (!id) return;
    if (name === 'notes') body = { action: 'job_notes', job_id: id, notes: String(r.getValue() || '') };
    if (name === 'ops_action' && e.value) {
      if (e.value === 'cancel_and_refund') {
        const ui = SpreadsheetApp.getUi();
        if (ui.alert('Cancel job ' + id + ' and refund the customer in full?', ui.ButtonSet.YES_NO) !== ui.Button.YES) { r.clearContent(); return; }
      }
      body = { action: String(e.value), job_id: id };
    }
  }
  if (!body) return;
  body.by = Session.getActiveUser().getEmail() || 'ops';
  try {
    const out = appCall_('post', 'ops/action', body);
    if (tab === 'Fee cards' && out.fee_card) {
      sh.getRange(row, h.fee_card_id).setValue(out.fee_card.id);
      r.setNote('');
    }
    log_('info', 'onOpsEdit', JSON.stringify(body).slice(0, 400));
    toast_('Saved to the app: ' + body.action.replace(/_/g, ' '));
    if (name === 'ops_action') {
      const extra = out && out.status ? ' (tradie is now ' + out.status + (out.paused_trades && out.paused_trades.length ? ', paused: ' + out.paused_trades.join(', ') : '') + ')' : '';
      r.setNote('Done ' + fmtDate_(new Date()) + ' by ' + body.by + ': ' + body.action + extra);
      r.clearContent();
    }
  } catch (err) {
    log_('error', 'onOpsEdit', err.message + ' ' + JSON.stringify(body).slice(0, 300));
    toast_('Not saved to the app: ' + err.message);
    r.setNote('Not saved to the app (' + fmtDate_(new Date()) + '): ' + err.message);
    if (name !== 'notes' && tab !== 'Fee cards') r.setValue(e.oldValue === undefined ? '' : e.oldValue);
  }
}

// ---------------------------------------------------------------- triggers
function installTriggers() {
  const keep = ['onComplaintForm', 'onPrivacyForm', 'onIncidentForm'];
  ScriptApp.getProjectTriggers().forEach(t => { if (keep.indexOf(t.getHandlerFunction()) === -1) ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('every5Minutes').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('syncOnboardingBookings').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('hourly').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('dailyJobs').timeBased().everyDays(1).atHour(7).inTimezone(TZ).create();
  ScriptApp.newTrigger('syncFromApp').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('onOpsEdit').forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
  log_('info', 'installTriggers', 'Scheduled jobs installed');
  toast_('Automations on. Next: InaSec > 4. Run self-test.');
}

// ---------------------------------------------------------------- forms
function createForms() {
  const props = PropertiesService.getScriptProperties();
  const folder = (() => { try { return DriveApp.getFolderById(FORMS_FOLDER_ID); } catch (e) { return DriveApp.getRootFolder(); } })();
  const privacyNote = 'We use what you send only to deal with your request. See our privacy policy at ' + cfg_('site_url') + '/privacy.html';

  if (!props.getProperty('FORM_COMPLAINT')) {
    const f = FormApp.create('InaSec: tell us about a problem');
    f.setDescription('Use this form for a complaint, a cancellation fee you think is wrong, or anything else that went badly. We reply within 2 business days. ' + privacyNote);
    try { f.setRequireLogin(false); } catch (e) { }
    f.addTextItem().setTitle('Your name').setRequired(true);
    f.addTextItem().setTitle('Email').setRequired(true).setValidation(FormApp.createTextValidation().requireTextIsEmail().build());
    f.addTextItem().setTitle('Mobile');
    f.addTextItem().setTitle('Job reference (starts with WR-)');
    f.addMultipleChoiceItem().setTitle('What is it about?').setChoiceValues(['Complaint', 'Cancellation fee dispute', 'Other']).setRequired(true);
    f.addParagraphTextItem().setTitle('What happened?').setRequired(true);
    f.addParagraphTextItem().setTitle('What would put it right?');
    f.setConfirmationMessage('Thanks. We\'ve got it and will reply within 2 business days.');
    finishForm_(f, folder, 'FORM_COMPLAINT', 'onComplaintForm', 'complaint_form_url');
  }
  if (!props.getProperty('FORM_PRIVACY')) {
    const f = FormApp.create('InaSec: privacy request');
    f.setDescription('Ask to see, correct or delete the information we hold about you, opt out of marketing, or make a privacy complaint. Please don\'t attach or type any ID numbers. We\'ll contact you to confirm it\'s you. We respond within 30 days.');
    try { f.setRequireLogin(false); } catch (e) { }
    f.addTextItem().setTitle('Your name').setRequired(true);
    f.addTextItem().setTitle('Email').setRequired(true).setValidation(FormApp.createTextValidation().requireTextIsEmail().build());
    f.addTextItem().setTitle('Mobile');
    f.addMultipleChoiceItem().setTitle('What would you like to do?').setRequired(true).setChoiceValues(
      ['Privacy: access', 'Privacy: correction', 'Privacy: deletion', 'Privacy: marketing opt-out', 'Privacy: complaint']);
    f.addParagraphTextItem().setTitle('Details');
    f.setConfirmationMessage('Thanks. We\'ll confirm it\'s you and respond within 30 days.');
    finishForm_(f, folder, 'FORM_PRIVACY', 'onPrivacyForm', 'privacy_form_url');
  }
  if (!props.getProperty('FORM_INCIDENT')) {
    const f = FormApp.create('InaSec: incident report (team only)');
    f.setDescription('Report anything that might be a data breach or a safety incident: a lost phone, an email sent to the wrong person, ID found somewhere it shouldn\'t be, a threat to a customer or tradie. Report first, investigate later. Don\'t include ID numbers or copies of documents.');
    try { f.setRequireLogin(true); } catch (e) { }
    f.addTextItem().setTitle('Your name').setRequired(true);
    f.addParagraphTextItem().setTitle('What happened?').setRequired(true);
    f.addCheckboxItem().setTitle('What information might be involved?').setChoiceValues(
      ['Photo ID', 'Licence or insurance documents', 'Customer addresses', 'Phone numbers or emails', 'Payment information', 'None or unsure']);
    f.addTextItem().setTitle('Roughly how many people are affected?');
    f.addMultipleChoiceItem().setTitle('Is it contained?').setChoiceValues(['Yes', 'No', 'Unsure']).setRequired(true);
    f.addParagraphTextItem().setTitle('What have you done so far?');
    finishForm_(f, folder, 'FORM_INCIDENT', 'onIncidentForm', 'incident_form_url');
  }
  toast_('Forms created in Drive > InaSec > 05 Forms. Links are on the Config tab. Next: 3. Install automations.');
}

function finishForm_(form, folder, prop, handler, cfgKey) {
  DriveApp.getFileById(form.getId()).moveTo(folder);
  ScriptApp.newTrigger(handler).forForm(form).onFormSubmit().create();
  PropertiesService.getScriptProperties().setProperty(prop, form.getId());
  setCfg_(cfgKey, form.getPublishedUrl());
  log_('info', 'createForms', prop + ' ' + form.getPublishedUrl());
}

function answers_(e) {
  const o = {};
  e.response.getItemResponses().forEach(r => { const v = r.getResponse(); o[r.getItem().getTitle()] = Array.isArray(v) ? v.join(', ') : v; });
  return o;
}

function onComplaintForm(e) {
  const a = answers_(e);
  withLock_(() => append_('Requests', { received_at: new Date(), type: a['What is it about?'] === 'Other' ? 'Other' : a['What is it about?'],
    name: a['Your name'], email: a['Email'], mobile: a['Mobile'], job_id: a['Job reference (starts with WR-)'],
    details: a['What happened?'], outcome_wanted: a['What would put it right?'], status: 'acknowledged', acknowledged_at: new Date(), source: 'form' }));
  mail_(a['Email'], 'We\'ve received your message', ['Hi ' + (a['Your name'] || 'there') + ',',
    'Thanks for letting us know. A person will look at it and reply within 2 business days.',
    'In the first three months after launch, any disputed cancellation fee is refunded first and reviewed after.', 'The InaSec team']);
  ops_('New ' + String(a['What is it about?']).toLowerCase() + ' from ' + a['Your name'], [table_(Object.keys(a).map(k => [k, a[k]]))]);
}

function onPrivacyForm(e) {
  const a = answers_(e);
  withLock_(() => append_('Requests', { received_at: new Date(), type: a['What would you like to do?'], name: a['Your name'],
    email: a['Email'], mobile: a['Mobile'], details: a['Details'], status: 'acknowledged', acknowledged_at: new Date(), source: 'form' }));
  mail_(a['Email'], 'Your privacy request', ['Hi ' + (a['Your name'] || 'there') + ',',
    'We\'ve received your request. We\'ll contact you to confirm it\'s you, then respond within 30 days.',
    'Please don\'t send copies of ID by email.', 'The InaSec team'], { replyTo: 'privacy@inasec.com.au' });
  ops_('Privacy request: ' + a['What would you like to do?'], [table_(Object.keys(a).map(k => [k, a[k]])), 'Respond within 30 days (control D11).']);
}

function onIncidentForm(e) {
  const a = answers_(e);
  withLock_(() => append_('Incidents', { reported_at: new Date(), reported_by: a['Your name'], what_happened: a['What happened?'],
    data_involved: a['What information might be involved?'], people_affected: a['Roughly how many people are affected?'],
    contained: a['Is it contained?'], actions_taken: a['What have you done so far?'] }));
  ops_('INCIDENT reported by ' + a['Your name'], [table_(Object.keys(a).map(k => [k, a[k]])),
    'Follow the data breach response plan: contain today, assess within 30 days. Drive > InaSec > 04 Compliance.']);
}

// ---------------------------------------------------------------- self-test
function selfTest() {
  TEST_MODE = true;
  const results = [], ids = {};
  const ok = (name, cond, extra) => results.push((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' (' + extra + ')' : ''));
  try {
    const zone = String(cfg_('zone_postcodes')).split(',')[0].trim();
    const email = 'selftest+' + Date.now() + '@example.com';
    let r = withLock_(() => handleTradieApply_({ tradie: { email: email, mobile: '0400000000', first_name: 'Test', business_name: 'Self Test Plumbing',
      trades: ['plumber'], base_postcode: zone, licence_number: 'L-TEST', terms: 'accepted', id_file: 'should-be-dropped.jpg' } }));
    ids.tradie = r.tradie_id;
    ok('tradie application saved', !!r.tradie_id);
    const t = find_('Tradies', 'tradie_id', ids.tradie);
    ok('mobile kept as text with leading zero', t && String(t.mobile) === '0400000000', t && t.mobile);
    ok('file field dropped', t && !('id_file' in t && t.id_file));
    withLock_(() => patch_('Tradies', t._row, { status: 'active', online: true }));

    r = withLock_(() => handleJobRequest_({ trade: 'plumber', issue: 'Burst pipe', postcode: zone, customer_name: 'Test Customer',
      customer_mobile: '0400000001', address: '1 Test St', when: 'schedule', description: '=HYPERLINK("x")' }));
    ids.job = r.job_id;
    ok('job request saved', !!r.job_id, r.error);
    let j = find_('Jobs', 'job_id', ids.job);
    ok('formula text neutralised', j && String(j.description).charAt(0) !== '=');
    ok('booking fee from Config', j && Number(j.booking_fee) === Number(cfg_('booking_fee')));

    r = withLock_(() => handleOffer_({ job_id: ids.job, tradie_id: ids.tradie, eta_min: 25, call_out: 1 }));
    ids.offer = r.offer_ref;
    ok('offer priced by server, not the app', r.call_out === Number(cfg_('tier1_price')), 'call_out ' + r.call_out);
    ok('offer total includes booking fee', r.customer_total === Math.round((Number(cfg_('tier1_price')) + Number(cfg_('booking_fee'))) * 100) / 100);

    withLock_(() => handleJobStatus_({ job_id: ids.job, status: 'booked', offer_ref: ids.offer }));
    let c = withLock_(() => handleJobStatus_({ job_id: ids.job, status: 'cancelled' }));
    ok('cancel within free window is free', c.cancel_fee === 0, c.why);
    // undo the cancel for the rest of the test
    j = find_('Jobs', 'job_id', ids.job);
    withLock_(() => patch_('Jobs', j._row, { status: 'booked', cancelled_at: '', cancel_fee: '', cancel_reason: '' }));
    ['on_way', 'arrived', 'completed'].forEach(s => withLock_(() => handleJobStatus_({ job_id: ids.job, status: s, tradie_id: ids.tradie })));
    withLock_(() => handleJobConfirm_({ job_id: ids.job, rating: 5, review: 'Great' }));
    SpreadsheetApp.flush();
    HDR_CACHE = {};
    j = find_('Jobs', 'job_id', ids.job);
    const share = Math.round(Number(cfg_('tier1_price')) * Number(cfg_('platform_share')) * 100) / 100;
    ok('job confirmed', j.status === 'confirmed');
    ok('customer_total formula', Math.abs(Number(j.customer_total) - (Number(cfg_('tier1_price')) + Number(cfg_('booking_fee')))) < 0.001, j.customer_total);
    ok('late formula', j.late === false, String(j.late));
    ok('wizz_share formula', Math.abs(Number(j.wizz_share) - share) < 0.001, j.wizz_share);
    ok('tradie_payout formula', Math.abs(Number(j.tradie_payout) - (Number(cfg_('tier1_price')) - share)) < 0.001, j.tradie_payout);
    ok('payout scheduled', j.payout_status === 'scheduled');
    const t2 = find_('Tradies', 'tradie_id', ids.tradie);
    ok('jobs_done rollup', Number(t2.jobs_done) === 1, t2.jobs_done);
    const out = withLock_(() => handleJobRequest_({ trade: 'plumber', postcode: '9999', customer_mobile: '0400000002' }));
    ok('outside zone goes to waitlist', out.error === 'outside_zone');
  } catch (e) {
    results.push('FAIL error: ' + e.message);
  } finally {
    withLock_(() => {
      [['Offers', 'offer_ref', ids.offer], ['Jobs', 'job_id', ids.job], ['Tradies', 'tradie_id', ids.tradie], ['Waitlist', 'mobile', '0400000002']]
        .forEach(([tab, f, v]) => { if (!v) return; const row = find_(tab, f, v); if (row) sheet_(tab).getRange(row._row, 1, 1, inputWidth_(tab)).clearContent(); });
      compact_('Offers'); compact_('Jobs'); compact_('Tradies'); compact_('Waitlist');
    });
    TEST_MODE = false;
  }
  const failed = results.filter(r => r.indexOf('FAIL') === 0).length;
  log_(failed ? 'error' : 'info', 'selfTest', results.join(' | '));
  try { SpreadsheetApp.getUi().alert('Self-test: ' + (failed ? failed + ' failed' : 'all passed'), results.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK); }
  catch (e) { console.log(results.join('\n')); }
}

// Remove blank rows left in the middle of a tab (input columns only), keeping formulas intact
function compact_(tab) {
  const sh = sheet_(tab), w = inputWidth_(tab), last = nextRow_(sh) - 1;
  if (last < 2) return;
  const vals = sh.getRange(2, 1, last - 1, w).getValues();
  const kept = vals.filter(r => r[0] !== '' && r[0] !== null);
  if (kept.length === vals.length) return;
  sh.getRange(2, 1, vals.length, w).clearContent();
  if (kept.length) sh.getRange(2, 1, kept.length, w).setValues(kept);
}
