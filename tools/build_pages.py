"""Rebuild pages whose <main> lives in _src/. Keeps each page's own <head>, header and footer.
Run from the repo root:  python3 tools/build_pages.py"""
import re, pathlib
PAGES = {
    "tradies.html": "_src/tradies.main.html",
    "apply.html": "_src/apply.main.html",
    "terms.html": "_src/legal/terms.main.html",
    "tradie-terms.html": "_src/legal/tradie-terms.main.html",
    "privacy.html": "_src/legal/privacy.main.html",
}
for page, src in PAGES.items():
    p = pathlib.Path(page); html = p.read_text()
    main = pathlib.Path(src).read_text().strip()
    new, n = re.subn(r"<main[\s\S]*?</main>", lambda m: main, html, count=1)
    assert n == 1, page
    p.write_text(new); print("built", page)
