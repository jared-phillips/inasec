"""Retake the phone screenshots the website shows (assets/img/screens/*.webp) from the real apps.

Run from the repo root, with a local server on port 8811:
    python3 -m http.server 8811 &
    pip install playwright pillow && python3 -m playwright install chromium
    python3 tools/screens.py            # all screens
    python3 tools/screens.py c-track    # just one

Each screen is the app at 390x844 (an iPhone 14/15 viewport) at 3x, saved at 2x as WebP. The preview banner,
the prototype buttons and notifications are hidden so the screens read cleanly. The apps run in their demo mode,
so the people, prices and ratings on these screens are example data, and the site says so under them.
Optional: set ARCHIVO_WOFF2=/path/to/archivo.woff2 to use the brand font when Google Fonts can't be reached.
"""
import asyncio, io, os, sys
from playwright.async_api import async_playwright
from PIL import Image

BASE = "http://localhost:8811/"
OUT = "assets/img/screens"
FONT = os.environ.get("ARCHIVO_WOFF2")
HIDE = "#tt-preview-banner,.demo,.toast{display:none!important} body:has(#tt-preview-banner) .shell{height:100%!important}"

ONLINE = 'document.querySelector("#online").click()'
SEND = 'document.querySelector("#lic").value="312447C";document.querySelector("#send-offer").click()'
NEXT = 'document.querySelector("#primary").click()'
SCREENS = {
    "c-home":    ("app/index.html", ['document.querySelector("#tiles [data-trade=plumber]").click()']),
    "c-issue":   ("app/index.html#plumber", ['document.querySelector("#issues input").click()']),
    "c-offers":  ("app/index.html#demo-offers", []),
    "c-pay":     ("app/index.html#demo-offers", ["wait:500", 'document.querySelector("[data-choose]").click()']),
    "c-track":   ("app/index.html#demo-track", []),
    "c-confirm": ("app/index.html#demo-confirm", ["wait:800", 'document.querySelectorAll("#stars button")[4].click()']),
    "p-online":  ("app/pro-demo.html", [ONLINE]),
    "p-offer":   ("app/pro-demo.html", [ONLINE, "wait:3800"]),
    "p-job":     ("app/pro-demo.html", [ONLINE, "wait:3800", SEND, "wait:4200", NEXT]),
    "p-payout":  ("app/pro-demo.html", [ONLINE, "wait:3800", SEND, "wait:4200", NEXT, NEXT, NEXT, NEXT, "wait:800"]),
}

async def main(names):
    font = open(FONT, "rb").read() if FONT else None
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None)   # CHROME=/path to use an installed Chrome
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
        if font:
            css = "@font-face{font-family:'Archivo';src:url(https://fonts.gstatic.com/a.woff2) format('woff2');font-weight:100 900;font-stretch:62% 125%}"
            await ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(body=css, content_type="text/css"))
            await ctx.route("https://fonts.gstatic.com/**", lambda r: r.fulfill(body=font, content_type="font/woff2"))
        os.makedirs(OUT, exist_ok=True)
        for name in names:
            url, steps = SCREENS[name]
            pg = await ctx.new_page()
            await pg.goto(BASE + url, wait_until="load")
            await pg.add_style_tag(content=HIDE)
            await pg.wait_for_timeout(1800)
            for s in steps:
                if s.startswith("wait:"): await pg.wait_for_timeout(int(s[5:]))
                else: await pg.evaluate(s); await pg.wait_for_timeout(700)
            await pg.wait_for_timeout(600)
            png = await pg.screenshot()
            Image.open(io.BytesIO(png)).convert("RGB").resize((780, 1688), Image.LANCZOS).save(f"{OUT}/{name}.webp", "WEBP", quality=82, method=6)
            print("saved", name)
            await pg.close()
        await b.close()

asyncio.run(main(sys.argv[1:] or list(SCREENS)))
