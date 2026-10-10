# Getting this into Webflow

**Recommendation:** put only the marketing pages (`index.html`, `tradies.html`, `apply.html`) in Webflow. Keep `app/` (customer tracking app + tradie app) on Vercel at `app.tradetap.com.au`. Live tracking, payments and the tradie app need code and realtime data that Webflow can't host, and the marketing site just links across.

## Option A: Webflow MCP (what worked for Voltt)

1. Open the Webflow Designer for the new site and keep that tab in the foreground. The MCP connection drops if you switch tabs.
2. Create the page shells first: Home, Tradies, Apply.
3. For each page, insert the whole `<main>…</main>` block in **one** `whtml_builder` call to the body. Element IDs change between calls, so piecemeal inserts break.
4. Paste `assets/css/tokens.css` + `assets/css/site.css` into **Site settings → Custom code → Head** inside a `<style>` tag, or rebuild the tokens as Webflow variables (colour, font, radius) for long-term editing.
5. Paste `assets/js/config.js` and `assets/js/site.js` into **Before </body>** custom code.

## Option B: code embed per section

Faster but less editable. Drop each `<section>` into an Embed element. Good for the apply form, whose multi-step logic lives in `site.js`.

## Forms

The apply form posts JSON to the Make webhook in `config.js → endpoints.tradieApply`. If you'd rather use a native Webflow form, keep the field `name`s identical to those in `apply.html`; they match the Supabase `tradies` columns and the Make scenario mapping.

## Rename

The brand appears as plain text "Tradetap". If the name changes, run one find-and-replace across the repo and update `config.js → brand/domain`.
