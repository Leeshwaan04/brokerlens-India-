"""Automated Real-Time News, Blogs & Articles Generation Engine.

Generates timely, high-quality, data-backed publications across four distinct categories:
  1. Real-Time Market News & Dispatches (/news/indian-stock-market-wrap-*/, sectoral pulses)
  2. Live IPO Bidding & Allotment Bulletins (/news/ipo-*-live-subscription-*/)
  3. Educational Blogs & Practical Investor Guides (/news/*-guide/, taxation, demat security)
  4. Empirical Research & Industry Analysis Articles (/news/*-study/, broker market share)

Features:
  - CLI execution with `--live` flag for real-time exchange pulls (NSE pulse + IPO APIs).
  - Pre-rendered static HTML with Schema.org NewsArticle and BlogPosting JSON-LD.
  - JSON API feed generation at `site/data/news.json` for client-side SPA instant rendering.
  - Full RSS 2.0 feed generation at `site/feed.xml`.
  - Zero external npm dependencies; strict standard library Python.
  - Zero em dashes or en dashes anywhere.
"""
from __future__ import annotations

import argparse
import datetime
import html
import json
import os
import re
import sys

try:
    from . import ipo_facts
    from .common import log
except ImportError:  # run as a script
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from pipeline import ipo_facts
    from pipeline.common import log

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _esc(s):
    return html.escape(str(s or ""), quote=True)


NEWS_DATES_PATH = os.path.join(ROOT, "data", "manual", "news_first_published.json")
_DATED_SLUG = re.compile(r"\d{4}-\d{2}-\d{2}")


def stable_article_dates(articles, today_iso, registry):
    """Give evergreen articles their real first-published date. Returns the
    registry, updated with any evergreen slug seen for the first time.

    Most of the corpus is built with today's date, so every daily rebuild
    re-stamped unchanged guides as newly published (datePublished,
    dateModified and the visible date all moved each day), which is the
    faked freshness search engines discount. A slug that carries its own
    date (the daily market wrap) genuinely is today's and is left alone."""
    for art in articles:
        slug = art.get("slug") or ""
        if _DATED_SLUG.search(slug):
            continue
        first = registry.get(slug)
        if first is None:
            first = registry[slug] = art.get("date") or today_iso
        if art.get("date") == today_iso and first != today_iso:
            art["date"] = first
            art["date_str"] = _format_date(first)
    return registry


def _format_date(d_str):
    if not d_str:
        return "Recent"
    try:
        dt = datetime.date.fromisoformat(str(d_str)[:10])
        return dt.strftime("%d %B %Y")
    except Exception:
        return str(d_str)


def _slugify(s):
    return re.sub(r"[^a-z0-9]+", "-", str(s or "").lower()).strip("-")


def _extract_upper_price(band_str):
    # A plain \d+ splits on the decimal point, so "Rs 99.50 to Rs 105.50"
    # returned ['99','50','105','50'] and this took the last fragment (50)
    # instead of the real upper band (105.5) - silently wrong for any
    # paise-denominated band, feeding directly into the published estimated
    # listing price and gain percentage.
    nums = re.findall(r"\d+(?:\.\d+)?", str(band_str or ""))
    return float(nums[-1]) if nums else 0.0


def _compute_read_time(body_html):
    """Real minutes-to-read from the article's own body text, at ~220 wpm,
    computed on the pure authored body (before _inject_mid_article_breaks()
    adds its sponsor/ad boilerplate at write time) - not a hand-typed literal
    that can drift from whatever the body actually says."""
    words = len(re.sub(r"<[^>]+>", " ", body_html or "").split())
    minutes = max(1, round(words / 220))
    return "%d min read" % minutes


def _inject_mid_article_breaks(body_html):
    """Injects a high-converting contextual Demat callout midway through the article.

    This used to also inject a manual <ins class="adsbygoogle"> in-article unit,
    but its data-ad-slot ("brokerlens-in-article") was a placeholder string, never
    a real numeric id issued by the AdSense dashboard, so it could never have
    served an ad. Removed in favour of site-wide Auto ads (theme-init.js), which
    needs no per-unit slot id and lets Google place/size units itself."""
    mid_break = """
    <div class="card in-article-lead-card" style="margin:24px 0;padding:16px 20px;background:var(--bg-raised);border-left:4px solid var(--accent);box-shadow:var(--shadow-sm)">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <div style="font-weight:700;font-size:14px;color:var(--text)">Apply for Upcoming IPOs with Rs 0 Delivery Brokerage</div>
        <span class="badge badge-verified" style="font-size:11px">Zero Account Opening Fee</span>
      </div>
      <p class="xs muted" style="margin:6px 0 12px 0;line-height:1.5">Open a paperless Demat account in 5 minutes with zero equity delivery fees, flat Rs 11 F&amp;O orders, and seamless UPI ASBA bidding with Indiabulls Securities.</p>
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">
        <a class="btn btn-primary btn-sm" href="https://indiabullssecurities.onelink.me/Kaqz/brokerlens" target="_blank" rel="sponsored noopener" style="font-weight:600">Open Free Demat Account &rarr;</a>
        <span class="xs faint">SEBI Reg. INZ000036136 &middot; 20+ Years Trusted &middot; Sponsored</span>
      </div>
    </div>
    """
    parts = body_html.split('<div class="section-title">')
    if len(parts) >= 3:
        return parts[0] + '<div class="section-title">' + parts[1] + mid_break + '<div class="section-title">' + '<div class="section-title">'.join(parts[2:])
    elif len(parts) == 2:
        return parts[0] + mid_break + '<div class="section-title">' + parts[1]
    return body_html + mid_break


def _session_date(stamp):
    """NSE's allIndices timestamp ('08-Nov-2026 15:30') as a date, else None."""
    for fmt in ("%d-%b-%Y %H:%M", "%d-%b-%Y %H:%M:%S", "%d-%b-%Y"):
        try:
            return datetime.datetime.strptime((stamp or "").strip(), fmt).date()
        except ValueError:
            continue
    return None


def generate_news_corpus(ingest_data, site_url="https://www.brokerlens.in"):
    """Builds a rich collection of data-driven news, educational blogs, and empirical articles."""
    articles = []
    now = datetime.datetime.now(datetime.timezone.utc)
    today_iso = now.date().isoformat()
    today_str = now.strftime("%d %B %Y")

    nse_d = ingest_data.get("nse") or {}
    mkt = nse_d.get("pulse") or {}
    indices = mkt.get("indices") or []
    nifty = next((i for i in indices if (i.get("name") or "").upper() == "NIFTY 50"), {})
    breadth = mkt.get("breadth") or {}
    gainers = nse_d.get("live", {}).get("gainers") or []
    losers = nse_d.get("live", {}).get("losers") or []
    most_active = nse_d.get("live", {}).get("most_active") or []
    # The ingest's universe is a dict ({symbol_count, companies, ...}); len() of it was
    # the number of keys, so the live wrap said "Active Equities: 3".
    _uni = nse_d.get("universe")
    _n_eq = ((_uni.get("symbol_count") or len(_uni.get("companies") or [])) if isinstance(_uni, dict)
             else len(_uni or []))
    active_count_str = "{:,}".format(_n_eq) if _n_eq else "-"
    ipos = nse_d.get("ipo") or {}
    current_ipos = ipos.get("current") or []
    upcoming_ipos = ipos.get("upcoming") or []

    # =========================================================================
    # 1. REAL-TIME MARKET NEWS & DISPATCHES
    # =========================================================================
    # Only real NSE figures, dated by the session they come from. This used to fall back
    # to a made-up 25,150.00 with a 0.00 change whenever NSE's index feed came back empty,
    # and to stamp the build date on it, so builds on 24 Oct, 29 Oct, 31 Oct and 7 Nov 2026
    # (three of them Saturdays) published "today's session" articles with that invented level.
    # No real level or no session date: no article.
    nifty_last, nifty_chg, nifty_pct = nifty.get("last"), nifty.get("change"), nifty.get("change_pct")
    session = _session_date(mkt.get("asof"))
    wrap_ok = session is not None and all(isinstance(v, (int, float)) for v in (nifty_last, nifty_chg, nifty_pct))
    if not wrap_ok:
        nifty_last = nifty_chg = nifty_pct = 0.0   # only so the template formats; the article is not published
    session_iso = session.isoformat() if session else today_iso
    session_str = session.strftime("%d %B %Y") if session else today_str
    sentiment = "advanced" if nifty_chg >= 0 else "declined"
    sign_str = "+" if nifty_chg >= 0 else ""

    top_gainers_html = "".join(
        '<li><a href="/stock/%s/" style="font-weight:700">%s</a>: Rs %s (<span class="up">+%.2f%%</span>) &middot; <a class="xs" href="/stock/%s/">Live Chart &rarr;</a></li>'
        % (_slugify(g.get("symbol")), _esc(g.get("symbol")), _esc(g.get("last")), g.get("change_pct", 0.0), _slugify(g.get("symbol")))
        for g in gainers[:5]
    ) or '<li>Top momentum tracked across NSE Nifty 50 constituents.</li>'

    top_losers_html = "".join(
        '<li><a href="/stock/%s/" style="font-weight:700">%s</a>: Rs %s (<span class="down">%.2f%%</span>) &middot; <a class="xs" href="/stock/%s/">Live Chart &rarr;</a></li>'
        % (_slugify(l.get("symbol")), _esc(l.get("symbol")), _esc(l.get("last")), l.get("change_pct", 0.0), _slugify(l.get("symbol")))
        for l in losers[:5]
    ) or '<li>Equities tracking broader market consolidation.</li>'

    market_article_slug = "indian-stock-market-wrap-%s" % session_iso
    market_article_title = "Indian Stock Market Today: Nifty 50 at %s, Key Gainers and Sectoral Action (%s)" % (
        "{:,.2f}".format(nifty_last) if isinstance(nifty_last, (int, float)) else str(nifty_last),
        session_str
    )
    market_article_desc = (
        "NSE market summary for %s: Nifty 50 %s by %s%.2f points. Review top gainers, losers, "
        "turnover, and exchange breadth disclosures."
        % (session_str, sentiment, sign_str, nifty_chg)
    )[:300]

    market_article_body = """
    <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
      Indian benchmark indices %s in the NSE session of %s, with the <strong>Nifty 50</strong>
      settling at <strong>%s</strong> (%s%.2f%%).
      Among Nifty 500 companies, %s advanced and %s declined.
    </p>

    <div class="section-title"><h2>Key Exchange Highlights</h2></div>
    <div class="grid g3" style="margin:16px 0">
      <div class="card stat">
        <div class="stat-label">NIFTY 50</div>
        <div class="stat-value">%s</div>
        <div class="stat-sub">%s%.2f pts (%s%.2f%%)</div>
      </div>
      <div class="card stat">
        <div class="stat-label">Nifty 500 Advances / Declines</div>
        <div class="stat-value">%s / %s</div>
        <div class="stat-sub">Market Breadth Ratio</div>
      </div>
      <div class="card stat">
        <div class="stat-label">Active Equities</div>
        <div class="stat-value">%s</div>
        <div class="stat-sub">Listed on NSE</div>
      </div>
    </div>

    <div class="grid g2" style="margin:20px 0">
      <div class="card" style="padding:16px">
        <h3 style="font-size:15px;margin-bottom:10px">Top Gainers</h3>
        <ul style="padding-left:18px;margin:0;line-height:1.7">%s</ul>
      </div>
      <div class="card" style="padding:16px">
        <h3 style="font-size:15px;margin-bottom:10px">Key Consolidators</h3>
        <ul style="padding-left:18px;margin:0;line-height:1.7">%s</ul>
      </div>
    </div>

    <div class="section-title"><h2>Investor &amp; Trading Implications</h2></div>
    <p>
      With benchmark indices testing structural levels, retail participation across discount brokers
      continues to center around index derivatives and systematic investment plans (SIPs).
      Traders monitoring execution costs should evaluate delivery and intraday fee schedules
      across top SEBI-registered brokers.
    </p>
    <div class="card" style="margin-top:16px;padding:16px;border-left:4px solid var(--accent)">
      <p style="margin:0"><strong>Broker Cost Comparison:</strong> Compare delivery and F&amp;O brokerage charges across
      <a href="/compare/zerodha-vs-groww/" data-link>Zerodha vs Groww</a>,
      <a href="/compare/groww-vs-angel-one/" data-link>Groww vs Angel One</a>, and
      <a href="/compare/zerodha-vs-upstox/" data-link>Zerodha vs Upstox</a> to optimize monthly trading expenses.</p>
    </div>
    """ % (
        sentiment, session_str,
        "{:,.2f}".format(nifty_last) if isinstance(nifty_last, (int, float)) else str(nifty_last),
        sign_str, nifty_pct,
        breadth.get("advances", "-"), breadth.get("declines", "-"),
        "{:,.2f}".format(nifty_last) if isinstance(nifty_last, (int, float)) else str(nifty_last),
        sign_str, nifty_chg, sign_str, nifty_pct,
        breadth.get("advances", "-"), breadth.get("declines", "-"),
        active_count_str,
        top_gainers_html,
        top_losers_html
    )

    if not wrap_ok:
        log("news: no market wrap, NSE's index feed gave no Nifty 50 level with a session date", "warn")
    articles.extend([] if not wrap_ok else [{
        "slug": market_article_slug,
        "title": market_article_title,
        "description": market_article_desc,
        "date": session_iso,
        "date_str": session_str,
        "category": "Market News",
        "category_badge": "badge-verified",
        "type": "NewsArticle",
        "read_time": "3 min read",
        "body_html": market_article_body,
    }])

    # The daily "Nifty Bank & Financial Services Pulse" and "Pre-Market Brief" are gone: both
    # were the same fixed text republished every day (weekends too) under a new date, with no
    # data in them, as NewsArticle pages. 57 of them were live by 7 Nov 2026; vercel.json now
    # redirects them to /news/.

    # =========================================================================
    # 2. LIVE IPO BIDDING & ALLOTMENT BULLETINS
    # =========================================================================
    for ipo in current_ipos[:10]:
        sym = ipo.get("symbol")
        if not sym:
            continue
        comp = ipo.get("company") or sym
        price_band = ipo.get("price_band") or "Disclosed on bid"
        b_end = _format_date(ipo.get("bidding_end"))
        sub = ipo.get("times_subscribed")
        sub_str = ("%.2fx" % sub) if sub is not None else "Bidding underway"

        ipo_slug = "ipo-%s-live-subscription-bidding-review" % sym.lower()
        ipo_title = "%s IPO Live Status: Subscribed %s, Price Band %s" % (comp, sub_str, price_band)
        ipo_desc = (
            "%s IPO is currently open for bidding. Price band is %s with issue closing on %s. "
            "Track live subscription numbers and broker application procedures."
            % (comp, price_band, b_end)
        )[:300]

        ipo_body = """
        <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
          The initial public offering of <strong>%s</strong> (%s) is open for public bidding on Indian exchanges.
          As per latest NSE disclosures, the issue has received bids for <strong>%s</strong> of the total shares offered.
        </p>

        <div class="section-title"><h2>Key Issue Information</h2></div>
        <div class="grid g3" style="margin:16px 0">
          <div class="card stat">
            <div class="stat-label">Price Band</div>
            <div class="stat-value" style="font-size:18px">%s</div>
            <div class="stat-sub">Per Equity Share</div>
          </div>
          <div class="card stat">
            <div class="stat-label">Subscription Multiple</div>
            <div class="stat-value">%s</div>
            <div class="stat-sub">Overall Demand</div>
          </div>
          <div class="card stat">
            <div class="stat-label">Bidding Closes</div>
            <div class="stat-value" style="font-size:18px">%s</div>
            <div class="stat-sub">UPI Mandate Cutoff: 5:00 PM</div>
          </div>
        </div>

        <div class="section-title"><h2>How to Apply Online via UPI</h2></div>
        <ol style="line-height:1.7;margin-bottom:20px">
          <li>Log into your registered Demat account on your broker's trading platform (Zerodha Kite, Groww, 5paisa, Angel One).</li>
          <li>Navigate to the <strong>IPO</strong> tab and locate <strong>%s</strong>.</li>
          <li>Enter your desired lot size and bid price (selecting the cut-off price is standard practice for retail investors).</li>
          <li>Enter your UPI ID (Google Pay, PhonePe, BHIM, or bank UPI handle) and submit the application.</li>
          <li>Approve the UPI mandate block request on your banking app before 5:00 PM on %s.</li>
        </ol>

        <div class="card" style="margin-top:16px;padding:16px;border-left:4px solid var(--accent)">
          <p style="margin:0"><strong>Full IPO Filing:</strong> View issue structure, registrar information, and issue dates on the
          <a href="/ipo/%s/" data-link>%s IPO Detailed Page</a> or track all upcoming issues on the <a href="/ipo/" data-link>IPO Tracker</a>.</p>
        </div>

        <p class="xs faint" style="margin-top:20px">
          Source: National Stock Exchange of India (NSE) public issue disclosures. BrokerLens does not publish
          grey market premium (GMP) or provide investment advice.
        </p>
        """ % (
            _esc(comp), _esc(sym), _esc(sub_str),
            _esc(price_band), _esc(sub_str), _esc(b_end),
            _esc(comp), _esc(b_end),
            _esc(sym.lower()), _esc(comp)
        )

        articles.append({
            "slug": ipo_slug,
            "title": ipo_title,
            "description": ipo_desc,
            "date": today_iso,
            "date_str": today_str,
            "category": "IPO Bulletin",
            "category_badge": "badge-up",
            "type": "NewsArticle",
            "read_time": "3 min read",
            "body_html": ipo_body,
            "related_symbol": sym,
        })

    # Load manual GMP data if available
    gmp_data = {}
    gmp_path = os.path.join(ROOT, "data", "manual", "ipo_gmp.json")
    if os.path.exists(gmp_path):
        try:
            with open(gmp_path, "r", encoding="utf-8") as f:
                gmp_data = json.load(f)
        except Exception:
            gmp_data = {}

    curated_map = {}
    curated_path = os.path.join(ROOT, "data", "manual", "curated_ipos.json")
    if os.path.exists(curated_path):
        try:
            with open(curated_path, "r", encoding="utf-8") as f:
                curated_map = {item["symbol"].upper(): item for item in json.load(f) if item.get("symbol")}
        except Exception:
            curated_map = {}

    gmp_rows = []
    gmp_items_enriched = []
    for gsym, ginfo in gmp_data.items():
        c_info = curated_map.get(gsym.upper()) or {}
        gname = ginfo.get("company") or ginfo.get("company_name") or c_info.get("company") or gsym
        g_val = float(ginfo.get("gmp") if ginfo.get("gmp") is not None else ginfo.get("gmp_inr", 0.0))
        g_band = ginfo.get("price_band") or c_info.get("price_band") or "-"
        upper_px = _extract_upper_price(g_band)
        g_price = (upper_px + g_val) if upper_px > 0 else g_val
        g_pct = (g_val / upper_px * 100) if upper_px > 0 else 0.0
        g_trend = ipo_facts.gmp_trend(ginfo)
        g_updated = str(ginfo.get("last_updated") or ginfo.get("recorded_at") or today_iso)[:10]
        g_kostak = int(ginfo.get("kostak") if ginfo.get("kostak") is not None else ginfo.get("kostak_inr", 0))
        g_trend_icon = "&uarr;" if g_trend == "up" else ("&darr;" if g_trend == "down" else "&rarr;")
        g_trend_color = "var(--up)" if g_trend == "up" else ("var(--down)" if g_trend == "down" else "var(--text)")
        gmp_rows.append(
            f'<tr>'
            f'<td><strong>{_esc(gname)}</strong><br><span class="xs muted">{_esc(gsym)}</span></td>'
            f'<td class="num">{_esc(g_band)}</td>'
            f'<td class="num" style="color:var(--up);font-weight:700">+Rs {g_val:,.1f} ({g_pct:.1f}%)</td>'
            f'<td class="num">Rs {g_price:,.1f}</td>'
            f'<td class="num">Rs {g_kostak:,}</td>'
            f'<td style="text-align:center;color:{g_trend_color}">{g_trend_icon} {_esc(g_trend.capitalize())}</td>'
            f'<td class="xs muted" style="text-align:right">{_esc(g_updated)}</td>'
            f'</tr>'
        )
        gmp_items_enriched.append({
            "symbol": gsym,
            "company": gname,
            "gmp": g_val,
            "price_band": g_band,
            "upper_price": upper_px,
            "listing_price": g_price,
            "gain_pct": g_pct,
            "kostak": g_kostak,
            "trend": g_trend,
            "last_updated": g_updated,
            "history": ginfo.get("history") or [],
        })
    gmp_table_html = "".join(gmp_rows) if gmp_rows else '<tr><td colspan="7" class="muted">No active GMP quotes recorded today.</td></tr>'

    # Daily Live IPO GMP Bulletin
    gmp_article_slug = "ipo-gmp-today-live-grey-market-premium-rates"
    gmp_article_title = "IPO GMP Today: Live Grey Market Premium Rates, Kostak Rates and Expected Listing Gains"
    gmp_article_desc = (
        f"Daily IPO GMP tracker for {today_str}. Review latest grey market premiums, Kostak rates, "
        f"and estimated listing prices across Mainboard and SME IPOs with regulatory safeguards."
    )[:300]
    gmp_article_body = f"""
    <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
      Grey market premium (GMP) tracking provides an informal gauge of investor sentiment ahead of official public issue
      listing on the National Stock Exchange (NSE) and Bombay Stock Exchange (BSE). Below are the latest timestamped dealer
      quotes and expected listing figures on record as of {today_str}.
    </p>

    <div class="card" style="margin:20px 0;padding:16px;background:var(--bg-raised);border-left:4px solid var(--accent)">
      <div style="font-weight:700;font-size:14px;color:var(--text)">SEBI Regulatory Disclosures &amp; Investor Safeguards</div>
      <p class="xs muted" style="margin:6px 0 0 0;line-height:1.6">
        Grey market premiums reflect unofficial dealer-to-dealer transactions conducted outside SEBI-regulated exchanges.
        BrokerLens tracks these figures purely for educational transparency. Grey market prices do not represent an official
        guarantee of listing performance. Official price discovery occurs exclusively through the special pre-open auction
        on the listing morning between 9:00 AM and 9:45 AM IST on NSE and BSE.
      </p>
    </div>

    <div class="section-title"><h2>Current IPO Grey Market Premium Board ({today_str})</h2></div>
    <div class="table-scroll" style="margin:16px 0">
      <table class="data">
        <thead>
          <tr>
            <th>Company</th>
            <th class="num">Issue Price Band</th>
            <th class="num">Estimated GMP</th>
            <th class="num">Estimated Listing</th>
            <th class="num">Kostak Rate</th>
            <th style="text-align:center">Trend</th>
            <th style="text-align:right">Timestamp</th>
          </tr>
        </thead>
        <tbody>
          {gmp_table_html}
        </tbody>
      </table>
    </div>

    <div class="section-title"><h2>Understanding Grey Market Terminology</h2></div>
    <ul>
      <li><strong>Grey Market Premium (GMP):</strong> The informal premium over the public issue price that buyers are willing to pay per share before official exchange listing.</li>
      <li><strong>Kostak Rate:</strong> The fixed lump-sum profit paid to an IPO applicant for selling their application rights to a third party, regardless of whether shares are allotted.</li>
      <li><strong>Subject to Sauda (SS):</strong> An agreement where the seller receives a negotiated profit only if shares are actually allotted to the application.</li>
    </ul>

    <div class="section-title"><h2>How to Prepare Your Demat Account for Upcoming IPOs</h2></div>
    <p>
      Whether an issue commands a high or low GMP, participating in an IPO requires an active SEBI-registered Demat account
      with UPI ASBA capabilities. Investors can open accounts with zero account opening fees across India's leading discount brokers:
    </p>
    <div style="display:flex;flex-wrap:wrap;gap:10px;margin:16px 0">
      <a href="https://indiabullssecurities.onelink.me/Kaqz/brokerlens" target="_blank" rel="sponsored noopener" class="btn btn-primary small">Open Indiabulls Demat (Rs 0 Delivery) &rarr;</a>
      <a href="https://zerodha.com/open-account?c=ZE5729" target="_blank" rel="noopener sponsored" class="btn btn-outline small">Open Zerodha Kite Account &rarr;</a>
    </div>

    <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
      <p style="margin:0"><strong>Interactive IPO Tools:</strong> Explore the complete
      <a href="/ipo/gmp/" data-link>Real-Time IPO GMP Tracker</a> &middot;
      <a href="/ipo/sme/" data-link>NSE Emerge &amp; BSE SME Hub</a> &middot;
      <a href="/ipo/upcoming/" data-link>Upcoming IPO Calendar</a> &middot;
      <a href="/ipo/allotment-status/" data-link>Check Allotment Status Online</a>.</p>
    </div>
    """
    # Only with sourced quotes. data/manual/ipo_gmp.json held hand-typed values that a
    # script re-dated every day; with nothing sourced there is no bulletin to publish.
    articles.extend([] if not gmp_items_enriched else [{
        "slug": gmp_article_slug,
        "title": gmp_article_title,
        "description": gmp_article_desc,
        "date": today_iso,
        "date_str": today_str,
        "category": "IPO Bulletin",
        "category_badge": "badge-up",
        "type": "NewsArticle",
        "read_time": "4 min read",
        "body_html": gmp_article_body,
    }])

    # Individual High-Intent IPO GMP Bulletins
    for item in gmp_items_enriched:
        sym_l = _slugify(item["symbol"])
        comp_n = item["company"]
        g_val = item["gmp"]
        if g_val <= 0:
            continue
        g_band = item["price_band"]
        g_pct = item["gain_pct"]
        g_listing = item["listing_price"]
        g_kostak = item["kostak"]
        g_trend_str = item["trend"].capitalize()
        history_rows = "".join(
            f'<tr><td>{_esc(h.get("date"))}</td><td class="num" style="color:var(--up);font-weight:600">+Rs {float(h.get("gmp", 0)):,.1f}</td></tr>'
            for h in item.get("history", [])
        )
        hist_table = f"""
        <div class="table-scroll" style="margin:16px 0;max-width:380px">
          <table class="data">
            <thead><tr><th>Date</th><th class="num">Recorded GMP</th></tr></thead>
            <tbody>{history_rows}</tbody>
          </table>
        </div>
        """ if history_rows else ""

        single_gmp_slug = f"ipo-{sym_l}-gmp-today-grey-market-premium-listing-estimates"
        single_gmp_title = f"{comp_n} IPO GMP Today: Live Grey Market Premium, Kostak Rate & Listing Gain Estimates ({today_str})"
        single_gmp_desc = (
            f"{comp_n} IPO live GMP today ({today_str}): latest grey market quotes indicate +Rs {g_val:,.1f} "
            f"per share ({g_pct:.1f}% gain over issue price band {g_band}). Review expected listing price, "
            f"Kostak rate Rs {g_kostak:,}, and Demat application procedure."
        )[:300]

        single_gmp_body = f"""
        <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
          The grey market premium for <strong>{_esc(comp_n)}</strong> ({_esc(item["symbol"])}) is currently quoted at
          <strong>+Rs {g_val:,.1f}</strong> per equity share as of <strong>{_esc(today_str)}</strong>.
          Based on the upper price band of <strong>{_esc(g_band)}</strong>, the expected listing price is
          projected around <strong>Rs {g_listing:,.1f}</strong>, reflecting an estimated listing gain of
          <strong>+{g_pct:.1f}%</strong>.
        </p>

        <div class="section-title"><h2>{_esc(comp_n)} IPO GMP Snapshot ({_esc(today_str)})</h2></div>
        <div class="grid g3" style="margin:16px 0">
          <div class="card stat">
            <div class="stat-label">Price Band</div>
            <div class="stat-value" style="font-size:18px">{_esc(g_band)}</div>
            <div class="stat-sub">Issue Price Range</div>
          </div>
          <div class="card stat">
            <div class="stat-label">Current GMP</div>
            <div class="stat-value" style="font-size:18px;color:var(--up)">+Rs {g_val:,.1f}</div>
            <div class="stat-sub">Trend: {_esc(g_trend_str)}</div>
          </div>
          <div class="card stat">
            <div class="stat-label">Estimated Listing Price</div>
            <div class="stat-value" style="font-size:18px">Rs {g_listing:,.1f}</div>
            <div class="stat-sub">Expected Gain: +{g_pct:.1f}%</div>
          </div>
        </div>

        <div class="section-title"><h2>Historical GMP Trend</h2></div>
        <p>Tracking day-by-day dealer quotations provides visibility into changing retail appetite ahead of exchange debut:</p>
        {hist_table}

        <div class="section-title"><h2>Kostak Rate and Subject to Sauda</h2></div>
        <p>
          The Kostak rate for {_esc(comp_n)} IPO is quoted at <strong>Rs {g_kostak:,}</strong> per retail application.
          Kostak represents the fixed profit an applicant locks in by trading their IPO application rights before allotment.
          Investors should note that trading in the unofficial grey market is subject to counterparty risk as transactions
          are not settled or guaranteed by SEBI, NSE, or BSE.
        </p>

        <div class="section-title"><h2>How to Apply for {_esc(comp_n)} IPO via UPI</h2></div>
        <ol style="line-height:1.7;margin-bottom:20px">
          <li>Log into your registered Demat account on your broker app (Indiabulls Securities, Zerodha, Groww, Angel One).</li>
          <li>Navigate to the <strong>IPO</strong> section and choose <strong>{_esc(comp_n)}</strong>.</li>
          <li>Select the number of lots to bid for and choose the cut-off price.</li>
          <li>Enter your valid UPI Virtual Payment Address (VPA) and submit your application.</li>
          <li>Accept the UPI mandate request on your banking app (Google Pay, PhonePe, BHIM) before the 5:00 PM cutoff.</li>
        </ol>

        <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
          <p style="margin:0"><strong>Track Issue Details:</strong> Explore the complete
          <a href="/ipo/{_esc(sym_l)}/" data-link>{_esc(comp_n)} IPO Profile</a> &middot;
          <a href="/ipo/gmp/" data-link>All Live IPO GMP Rates</a> &middot;
          <a href="/ipo/allotment-status/" data-link>Check Allotment Status Online</a>.</p>
        </div>
        """
        articles.append({
            "slug": single_gmp_slug,
            "title": single_gmp_title,
            "description": single_gmp_desc,
            "date": today_iso,
            "date_str": today_str,
            "category": "IPO Bulletin",
            "category_badge": "badge-up",
            "type": "NewsArticle",
            "read_time": "3 min read",
            "body_html": single_gmp_body,
            "related_symbol": item["symbol"],
        })

    # Individual High-Intent IPO Allotment Guides
    for item in gmp_items_enriched[:6]:
        sym_l = _slugify(item["symbol"])
        comp_n = item["company"]
        allot_slug = f"how-to-check-{sym_l}-ipo-allotment-status-online"
        allot_title = f"How to Check {comp_n} IPO Allotment Status Online: Registrar, BSE & Demat Guide"
        allot_desc = (
            f"Step-by-step instructions to check {comp_n} IPO allotment status online. Direct verification links "
            f"for registrar portals (Link Intime, KFintech), BSE application check, and UPI refund unblocking timelines."
        )[:300]

        allot_body = f"""
        <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
          Following the close of bidding for <strong>{_esc(comp_n)}</strong> ({_esc(item["symbol"])}), the registrar
          finalizes the <strong>Basis of Allotment</strong> under SEBI's proportionate allocation framework.
          Investors can verify whether equity shares were allotted to their PAN or application number using official portals.
        </p>

        <div class="section-title"><h2>Step-by-Step Allotment Verification Methods</h2></div>
        
        <h3 style="font-size:15px;margin-top:16px">Method 1: Check via Registrar Official Portal</h3>
        <p>The designated registrar processes and validates all submitted bids against exchange master files:</p>
        <ol style="line-height:1.7">
          <li>Visit the official registrar allotment portal (Link Intime, KFin Technologies, or Bigshare Services).</li>
          <li>Select <strong>{_esc(comp_n)}</strong> from the dropdown list of active public issues.</li>
          <li>Choose your verification identifier: <strong>PAN Number</strong>, <strong>Application Number</strong>, or <strong>DP Client ID</strong>.</li>
          <li>Enter the chosen identifier along with the captcha code and click <strong>Submit</strong>.</li>
        </ol>

        <h3 style="font-size:15px;margin-top:16px">Method 2: Check via BSE India Direct Application Portal</h3>
        <p>BSE operates a central application verification service for all registered issues:</p>
        <ol style="line-height:1.7">
          <li>Navigate to the BSE Application Check portal (<a href="https://www.bseindia.com/investors/appli_check.aspx" target="_blank" rel="noopener">bseindia.com</a>).</li>
          <li>Select <strong>Equity</strong> under Issue Type.</li>
          <li>Choose <strong>{_esc(comp_n)}</strong> in the Issue Name dropdown.</li>
          <li>Enter your 10-character PAN and Application Number, then click <strong>Search</strong>.</li>
        </ol>

        <div class="section-title"><h2>Demat Credit and UPI Refund Timelines</h2></div>
        <ul>
          <li><strong>Shares Credited:</strong> If allotted, equity shares are credited directly to your CDSL or NSDL Demat account one business day before listing.</li>
          <li><strong>UPI Mandate Revocation:</strong> If not allotted or partially allotted, your bank will release the blocked funds within 24 to 48 hours of allotment finalization.</li>
          <li><strong>No Penalty / Deductions:</strong> No processing charges or penalties are levied on unsuccessful applications.</li>
        </ul>

        <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
          <p style="margin:0"><strong>Prepare for Next IPO:</strong> Not allotted? Open a free paperless Demat account with
          <a href="https://indiabullssecurities.onelink.me/Kaqz/brokerlens" target="_blank" rel="sponsored noopener">Indiabulls Securities</a>
          for zero delivery brokerage and fast UPI bidding on all upcoming public issues.</p>
        </div>
        """
        articles.append({
            "slug": allot_slug,
            "title": allot_title,
            "description": allot_desc,
            "date": today_iso,
            "date_str": today_str,
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "4 min read",
            "body_html": allot_body,
            "related_symbol": item["symbol"],
        })

    # SME IPO Guide & Trading Rules
    sme_article_slug = "sme-ipo-market-roundup-nse-emerge-bse-sme-trading-rules"
    sme_article_title = "SME IPO Investment Guide: NSE Emerge and BSE SME Trading Rules, Lot Sizes and Market Maker Safeguards"
    sme_article_desc = (
        "Comprehensive guide to investing in Indian SME IPOs on NSE Emerge and BSE SME. Understand 1-lot "
        "mandatory trading sizes, minimum application thresholds, liquidity considerations, and risk frameworks."
    )[:300]
    sme_article_body = """
    <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
      Small and Medium Enterprise (SME) IPOs on the <strong>NSE Emerge</strong> and <strong>BSE SME</strong> platforms have
      witnessed unprecedented retail and HNI subscription multiples in recent quarters. However, investing in SME public issues
      carries fundamentally different rules, liquidity dynamics, and risk parameters compared to Mainboard IPOs.
    </p>

    <div class="section-title"><h2>1. The Mandatory 1-Lot Trading Rule</h2></div>
    <p>
      The single most important distinction between Mainboard and SME equities is the secondary market trading unit.
      On the mainboard (NSE/BSE), once a company lists, retail investors can buy or sell as little as 1 individual share.
      On the SME platform, SEBI mandates that <strong>shares must be traded in standardized minimum lots</strong>
      (typically 1,000, 1,200, 2,000, or 3,000 shares per lot, depending on the share price).
    </p>
    <p>
      This means an investor who receives an allotment of 2,000 shares cannot exit 500 shares; they must place an order
      for the entire 2,000-share lot. Investors must ensure adequate liquidity in their trading ledger before taking positions.
    </p>

    <div class="section-title"><h2>2. High Application Minimums (Rs 1 Lakh to Rs 1.25 Lakh+)</h2></div>
    <p>
      To ensure that only informed investors with suitable risk appetite participate in early-stage growth companies,
      SEBI sets the minimum application size for SME IPOs at approximately Rs 1,00,000 or higher.
      Retail individual investors are restricted to a maximum application size of Rs 2,00,000 (typically 1 or at most 2 lots),
      while Non-Institutional Investors (NII / HNI) apply in tiers above Rs 2 Lakh.
    </p>

    <div class="section-title"><h2>3. The Role of Market Makers</h2></div>
    <p>
      Under SEBI (ICDR) Regulations, every SME IPO issuer is legally required to appoint an institutional Market Maker
      for a minimum duration of <strong>three years</strong> post-listing. The Market Maker is obligated to provide two-way
      continuous buy and sell quotes on the exchange order book with a maximum permitted bid-ask spread (typically 1% to 2%)
      to maintain baseline liquidity and prevent trading halts.
    </p>

    <div class="section-title"><h2>4. Key Risk Considerations for Retail Investors</h2></div>
    <ul>
      <li><strong>Lower Reporting Frequency:</strong> SME companies disclose audited financial results on a half-yearly basis, unlike mainboard companies which report quarterly earnings.</li>
      <li><strong>Circuit Filter Restraints:</strong> SME stocks frequently trade under strict 5% or 10% daily price bands, which can limit immediate order execution during severe corrections.</li>
      <li><strong>Migration to Mainboard:</strong> An SME listed company can migrate to the mainboard exchange after 2 years of listing, provided its paid-up capital exceeds Rs 10 Crore and net worth meets exchange eligibility criteria.</li>
    </ul>

    <div class="section-title"><h2>5. How to Apply for SME IPOs Online</h2></div>
    <p>
      Retail investors can apply for SME IPOs directly through online discount broker portals using UPI 2.0 ASBA:
    </p>
    <ol style="line-height:1.7;margin-bottom:20px">
      <li>Log into your broker app (Zerodha Kite, Groww, Angel One, Upstox, or Dhan).</li>
      <li>Navigate to the IPO section and select the active SME issue marked with the SME Emerge badge.</li>
      <li>Choose the application lot (1 Lot for standard retail bidding).</li>
      <li>Enter your UPI handle and approve the ASBA mandate in your UPI application before 5:00 PM on closing day.</li>
    </ol>

    <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
      <p style="margin:0"><strong>Explore SME Hub:</strong> Browse all active, upcoming, and listed SME issues on the
      <a href="/ipo/sme/" data-link>BrokerLens SME IPO Hub</a> or check grey market sentiment on the
      <a href="/ipo/gmp/" data-link>IPO GMP Board</a>.</p>
    </div>
    """
    articles.append({
        "slug": sme_article_slug,
        "title": sme_article_title,
        "description": sme_article_desc,
        "date": today_iso,
        "date_str": today_str,
        "category": "Blog & Guide",
        "category_badge": "badge-verified",
        "type": "BlogPosting",
        "read_time": "6 min read",
        "body_html": sme_article_body,
    })

    # Upcoming IPO Pipeline & DRHP Tracker
    pipeline_article_slug = "upcoming-ipos-in-india-pipeline-dates-expected-issue-size"
    pipeline_article_title = "Upcoming IPOs in India 2026: Expected Issue Dates, DRHP Filings and Sector Pipeline"
    pipeline_article_desc = (
        "Complete pipeline of upcoming IPOs in India. Track DRHP filings with SEBI, expected issue sizes, "
        "dates, and sector-wise public offerings across tech, financial services, and retail."
    )[:300]
    pipeline_article_body = """
    <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
      India's primary capital markets continue to attract high-quality corporate listings across new-age tech,
      financial institutions, logistics, and renewable energy. Retail investors and market participants can review
      the forward pipeline of upcoming public issues currently progressing through the SEBI regulatory review lifecycle.
    </p>

    <div class="section-title"><h2>1. High-Profile Upcoming IPOs in the Pipeline</h2></div>
    <ul>
      <li><strong>National Securities Depository Limited (NSDL):</strong> India's pioneering depository is planning an offer for sale (OFS) of up to 5.72 Crore equity shares, sponsored by IDBI Bank and NSE.</li>
      <li><strong>Reliance Jio Infocomm:</strong> India's largest telecom and digital infrastructure provider, expected to represent one of the country's largest public offerings.</li>
      <li><strong>Tata Sons / Tata Group Ventures:</strong> Continued capital-market listings across key Tata subsidiaries following the milestone listing of Tata Technologies.</li>
      <li><strong>HDB Financial Services:</strong> The retail NBFC arm of HDFC Bank, preparing for a milestone public listing to meet RBI upper-layer scale-based regulatory mandates.</li>
      <li><strong>Ather Energy:</strong> High-growth electric two-wheeler manufacturer expanding production capacity and R&amp;D through a combined fresh issue and OFS.</li>
      <li><strong>boAt (Imagine Marketing):</strong> Consumer audio and wearables brand looking to tap public markets for domestic manufacturing expansion.</li>
    </ul>

    <div class="section-title"><h2>2. The Journey from DRHP to Stock Exchange Listing</h2></div>
    <ol style="line-height:1.7;margin-bottom:20px">
      <li><strong>Draft Red Herring Prospectus (DRHP):</strong> The company submits its detailed draft document with SEBI, detailing financials, business risks, and promoter holdings.</li>
      <li><strong>SEBI Observation Letter:</strong> SEBI reviews disclosures, seeks clarifications, and issues an observation letter (typically valid for 12 months).</li>
      <li><strong>Red Herring Prospectus (RHP):</strong> The company files its finalized prospectus with the Registrar of Companies (RoC), specifying bidding dates and anchor investor allocations.</li>
      <li><strong>Price Band Announcement:</strong> 2 working days before issue opening, the company announces its price band and lot size in national newspapers and exchange circulars.</li>
      <li><strong>Public Bidding &amp; Allotment:</strong> 3-day bidding window, followed by T+1 basis of allotment and T+3 listing on NSE and BSE.</li>
    </ol>

    <div class="section-title"><h2>3. Steps to Get Ready for Bidding</h2></div>
    <p>
      Because high-profile IPOs often experience heavy bidding volume on their opening day, completing your Demat setup
      in advance ensures uninterrupted UPI ASBA participation:
    </p>
    <ul>
      <li>Ensure your bank account has a UPI ID enabled with an authorized bank that supports the Rs 5 Lakh IPO ASBA limit.</li>
      <li>Verify that the PAN registered on your Demat account exactly matches the PAN on your bank account to prevent mandate disqualification.</li>
      <li>Open Demat accounts with zero-brokerage partners for instant digital order submission:</li>
    </ul>

    <div style="display:flex;flex-wrap:wrap;gap:10px;margin:16px 0">
      <a href="https://indiabullssecurities.onelink.me/Kaqz/brokerlens" target="_blank" rel="sponsored noopener" class="btn btn-primary small">Open Indiabulls Demat (Rs 0 Delivery) &rarr;</a>
      <a href="https://zerodha.com/open-account?c=ZE5729" target="_blank" rel="noopener sponsored" class="btn btn-outline small">Open Zerodha Demat &rarr;</a>
    </div>

    <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
      <p style="margin:0"><strong>Stay Informed:</strong> Track all upcoming issues with dates and issue prices on the
      <a href="/ipo/upcoming/" data-link>Upcoming IPO Calendar</a> and check latest grey market sentiment on the
      <a href="/ipo/gmp/" data-link>IPO GMP Tracker</a>.</p>
    </div>
    """
    articles.append({
        "slug": pipeline_article_slug,
        "title": pipeline_article_title,
        "description": pipeline_article_desc,
        "date": today_iso,
        "date_str": today_str,
        "category": "IPO Bulletin",
        "category_badge": "badge-up",
        "type": "NewsArticle",
        "read_time": "5 min read",
        "body_html": pipeline_article_body,
    })

    # =========================================================================
    # 3. EDUCATIONAL BLOGS & PRACTICAL INVESTOR GUIDES
    # =========================================================================
    blogs_data = [
        {
            "slug": "best-stock-brokers-india-beginners-guide",
            "title": "How to Choose the Best Stock Broker in India: Discount vs Full-Service Bank Accounts",
            "description": "A comprehensive guide for Indian investors comparing flat-fee discount brokers (Zerodha, Groww) against bank-backed 3-in-1 accounts (ICICI Direct, HDFC Sky).",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "7 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Choosing a stock broker in India determines not just your trading expenses, but also your
              fund transfer speed, charting experience, and margin safety. Understanding the structural
              difference between discount and full-service brokers is the essential first step.
            </p>

            <div class="section-title"><h2>1. Discount Brokers vs Full-Service Brokers</h2></div>
            <p>
              <strong>Discount Brokers (Zerodha, Groww, Angel One, Upstox):</strong> Charge flat fees
              (typically Rs 0 for delivery and flat Rs 20 per trade for intraday/F&amp;O) regardless of trade size.
              They do not provide stock tips or relationship managers, focusing purely on technology and execution.
            </p>
            <p>
              <strong>Full-Service Bank Brokers (ICICI Direct, HDFC Securities, Kotak Neo):</strong> Often charge
              a percentage of your trade volume (0.10% to 0.50%), although many now offer competitive prepaid plans.
              They integrate savings bank accounts directly with demat and trading accounts in a 3-in-1 ecosystem.
            </p>

            <div class="section-title"><h2>2. Critical Evaluation Checklist</h2></div>
            <ul>
              <li><strong>Account Maintenance Charges (AMC):</strong> Some brokers charge Rs 300 to Rs 500 annually, while others offer lifetime zero AMC.</li>
              <li><strong>Depository Participant (DP) Charges:</strong> When selling equity shares from your demat account, CDSL/NSDL charges plus the broker's fee apply (usually Rs 13.50 to Rs 20 + GST per company per day).</li>
              <li><strong>Customer Complaint Ratio:</strong> Always check the broker's unresolved complaints per 10,000 clients published on the SEBI and NSE websites.</li>
            </ul>

            <div class="card" style="margin-top:16px;padding:16px;border-left:4px solid var(--accent)">
              <p style="margin:0"><strong>Interactive Comparison:</strong> Use our <a href="/compare/" data-link>Broker Comparison Tool</a>
              to review real regulatory client data and cost structures side by side.</p>
            </div>
            """
        },
        {
            "slug": "diwali-muhurat-trading-2026-timings-schedule-guide",
            "title": "Diwali Muhurat Trading 2026: Official Date, Timings (NSE & BSE Schedule), Samvat 2083 Rules & Stock Settlement",
            "description": "Complete official schedule for Diwali Muhurat Trading on Sunday, 8 November 2026: NSE and BSE pre-open, normal market, closing session timings, and settlement rules.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "6 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              The National Stock Exchange (NSE) and Bombay Stock Exchange (BSE) conduct a special one-hour Diwali Muhurat
              trading session on the occasion of Diwali Laxmi Pujan. This annual ritual marks the beginning of the
              new Hindu accounting year, <strong>Samvat 2083</strong>.
            </p>

            <div class="section-title"><h2>1. Official Date and Exchange Session Timings</h2></div>
            <p>
              Muhurat trading for 2026 is scheduled for <strong>Sunday, 8 November 2026</strong>. While regular trading is closed
              on weekends and on Tuesday, 10 November 2026 (Diwali-Balipratipada), the exchanges open for this designated one-hour live session.
            </p>
            <div class="table-scroll">
              <table class="data">
                <thead>
                  <tr>
                    <th>Session Stage</th>
                    <th>Equity &amp; F&amp;O Window (IST)</th>
                    <th>Commodity Derivatives (IST)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Block Deal Session</strong></td>
                    <td>13:50 to 14:05</td>
                    <td>Not applicable</td>
                  </tr>
                  <tr>
                    <td><strong>Pre-Open (order entry, matching, buffer)</strong></td>
                    <td>14:05 to 14:20</td>
                    <td>Not applicable</td>
                  </tr>
                  <tr>
                    <td><strong>Normal Market Session</strong></td>
                    <td>14:20 to 15:30 (15:15 for closing auction securities)</td>
                    <td>14:20 to 15:30</td>
                  </tr>
                  <tr>
                    <td><strong>Call Auction (Illiquid Securities)</strong></td>
                    <td>14:25 to 15:10</td>
                    <td>Not applicable</td>
                  </tr>
                  <tr>
                    <td><strong>Closing Auction Session (CAS securities)</strong></td>
                    <td>15:15 to 15:50</td>
                    <td>Not applicable</td>
                  </tr>
                  <tr>
                    <td><strong>Post-Close Session</strong></td>
                    <td>15:50 to 16:00</td>
                    <td>Not applicable</td>
                  </tr>
                  <tr>
                    <td><strong>Trade Modification Cut-off</strong></td>
                    <td>14:20 to 16:15</td>
                    <td>Until 15:40</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p class="xs muted" style="margin-top:8px">Sources: NSE circular 149/2026 (NSE/CMTR/76941, 19 Oct 2026) for equity and F&amp;O; NSE circular NSE/COM/76978 for commodity derivatives.</p>

            <div class="section-title"><h2>2. Important Trading and Settlement Rules</h2></div>
            <ul>
              <li><strong>Compulsory Settlement Obligations:</strong> All trades executed during the Muhurat trading session are firm and result in regular clearing corporation settlement obligations under standard rolling cycles.</li>
              <li><strong>No Intraday Carry-Forward:</strong> Intraday squared-off positions (MIS/CO) are automatically closed by your broker's risk management system before the session concludes.</li>
              <li><strong>Market Holiday Calendar:</strong> The market remains shut on Monday, 9 November 2026, and is an official exchange holiday on Tuesday, 10 November 2026 (Diwali-Balipratipada). Regular trading resumes on Wednesday, 11 November 2026.</li>
            </ul>

            <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
              <p style="margin:0"><strong>Exchange Reference:</strong> Verify full dates on the
              <a href="/stock-market-holidays/" data-link>NSE Trading Holidays Calendar</a> and evaluate brokerage fee structures using our
              <a href="/trade-costs/" data-link>Trade Cost Calculator</a>.</p>
            </div>
            """
        },
        {
            "slug": "tata-motors-demerger-tmcv-vs-tmpv-shareholders-guide",
            "title": "Tata Motors Demerger Guide: TMCV vs TMPV Share Allocation Ratio, Listing Date & Stock Price Action",
            "description": "What Tata Motors shareholders need to know about the commercial vehicles (TMCV) and passenger vehicles (TMPV) demerger: record date, allotment ratio, and trading facts.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "6 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              The National Company Law Tribunal (NCLT) approved composite scheme of arrangement for the demerger of Tata Motors
              Limited into two separate listed entities represents one of the largest corporate restructuring exercises in Indian automotive history.
            </p>

            <div class="section-title"><h2>1. Two Distinct Listed Automotive Entities</h2></div>
            <p>
              Following the demerger with an NSE corporate action record date of <strong>14 October 2025</strong>, the businesses are separated as:
            </p>
            <ul>
              <li><strong>TMCV (Tata Motors Limited):</strong> The commercial vehicles business comprising medium and heavy commercial vehicles, intermediate light commercial vehicles, small commercial vehicles, and buses, alongside related automotive investments.</li>
              <li><strong>TMPV (Tata Motors Passenger Vehicles Limited):</strong> The passenger vehicle company housing the domestic passenger vehicles business, electric mobility initiatives (EVs), Jaguar Land Rover (JLR), and allied vehicle technology subsidiaries.</li>
            </ul>

            <div class="section-title"><h2>2. Share Entitlement Ratio and Corporate Action Record</h2></div>
            <p>
              Under the approved scheme of arrangement, eligible shareholders of Tata Motors Limited received shares in the resulting entity on a <strong>1:1 ratio</strong>:
            </p>
            <ul>
              <li>For every 1 fully paid-up equity share of Rs 2 each held in Tata Motors, shareholders were allotted 1 fully paid-up equity share of Rs 2 each in Tata Motors Passenger Vehicles Limited.</li>
              <li>No cash consideration or capital reduction was involved in the share entitlement process.</li>
            </ul>

            <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
              <p style="margin:0"><strong>Head-to-Head Comparison:</strong> Review financial performance, historical price range, returns, and delivery volume side by side on our dedicated
              <a href="/compare/stocks/tmcv-vs-tmpv/" data-link>TMCV vs TMPV Comparison Page</a>.</p>
            </div>
            """
        },
        {
            "slug": "fo-trading-taxation-rules-india-stcg-audit",
            "title": "F&O Trading Taxation in India: Section 44AD, STCG vs Business Income & New STT Rules",
            "description": "Everything Indian derivative traders must know about tax filing: calculating turnover under Section 44AB, speculative vs non-speculative income, and carrying forward losses.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "8 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Trading Futures and Options (F&amp;O) in India carries specific tax obligations under the Income Tax Act.
              Unlike equity delivery gains which fall under Capital Gains, derivatives are classified as
              <strong>Non-Speculative Business Income</strong>.
            </p>

            <div class="section-title"><h2>1. How F&amp;O Turnover is Calculated</h2></div>
            <p>
              As per the Guidance Note issued by the Institute of Chartered Accountants of India (ICAI):
            </p>
            <ul>
              <li><strong>Futures Turnover:</strong> Absolute sum of profits and losses across all squared-off contracts.</li>
              <li><strong>Options Turnover:</strong> Absolute sum of profits and losses PLUS the premium received on the sale of options.</li>
            </ul>

            <div class="section-title"><h2>2. Tax Audit Thresholds (Section 44AB)</h2></div>
            <p>
              A mandatory tax audit by a chartered accountant applies if your annual trading turnover exceeds:
            </p>
            <ul>
              <li><strong>Rs 10 Crore</strong> (provided at least 95% of your transactions are conducted through digital banking channels).</li>
              <li>If turnover is below Rs 2 Crore and you declare profits less than 6% under presumptive taxation (Section 44AD), an audit may also be required when total income exceeds the basic exemption limit.</li>
            </ul>

            <div class="section-title"><h2>3. Loss Carry Forward Rules</h2></div>
            <p>
              F&amp;O business losses can be set off against any business income (except salary income) in the current financial year.
              Unabsorbed losses can be carried forward for up to <strong>8 assessment years</strong>, provided your income tax return (ITR-3)
              is filed before the mandatory due date.
            </p>
            """
        },
        {
            "slug": "demat-account-safety-freeze-guide",
            "title": "Demat Account Safety: How to Freeze or Lock Your Shares with NSDL and CDSL",
            "description": "A step-by-step security walkthrough explaining how to use NSDL Speed-e and CDSL Easiest to freeze your demat account and prevent unauthorized share transfers.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "5 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              As Indian retail investing transitions into digital-first smartphone platforms, safeguarding your
              demat account from phishing attacks, SIM swapping, and unauthorized debit transactions is critical.
            </p>

            <div class="section-title"><h2>1. NSDL and CDSL Online Freeze Facility</h2></div>
            <p>
              SEBI mandates that both central depositories provide retail investors with an instant online freeze facility.
              When enabled, no debit instruction slip (DIS) or API instruction can debit shares from your account.
            </p>
            <ul>
              <li><strong>CDSL Easiest:</strong> Login to the CDSL website, navigate to 'Account Freeze', and select either a debit freeze on specific ISINs or your entire 16-digit BO ID.</li>
              <li><strong>NSDL Speed-e:</strong> Log in with your credentials and activate the 'Freeze / Unfreeze' module for individual holdings or complete trading accounts.</li>
            </ul>

            <div class="section-title"><h2>2. Best Security Hygiene Practices</h2></div>
            <ol>
              <li>Enable Two-Factor Authentication (TOTP) via authenticator apps (Google Authenticator, Microsoft Authenticator) instead of SMS OTPs.</li>
              <li>Verify monthly NSDL/CDSL Consolidated Account Statements (CAS) sent directly from depositories to detect any discrepancies.</li>
              <li>Revoke inactive Power of Attorney (PoA) or DDPI authorizations if you no longer actively trade through old broker accounts.</li>
            </ol>
            """
        },
        {
            "slug": "hidden-charges-stock-brokers-amc-dp-pledge",
            "title": "Hidden Charges in Stock Trading: DP Charges, AMC, Call &amp; Trade, and Pledge Fees",
            "description": "Beyond headline Rs 20 brokerage: a line-by-line audit of secondary fees charged by Indian stock brokers that quietly erode investor returns.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "6 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              While zero brokerage on delivery and flat Rs 20 pricing dominate broker marketing, investors
              frequently encounter supplementary deductions on their contract notes and ledger statements.
            </p>

            <div class="section-title"><h2>1. Depository Participant (DP) Charges</h2></div>
            <p>
              DP charges are levied by depositories (CDSL/NSDL) and the broker whenever an equity share is debited from your demat account.
              This fee is charged per company per day, regardless of quantity sold:
            </p>
            <ul>
              <li>Zerodha: Rs 13.50 + 18% GST (approx Rs 15.93 per stock)</li>
              <li>Groww: Rs 13.50 + 18% GST (approx Rs 15.93 per stock)</li>
              <li>Bank Brokers: Often Rs 25 to Rs 50 + GST per debit transaction</li>
            </ul>

            <div class="section-title"><h2>2. Other Common Ancillary Fees</h2></div>
            <ul>
              <li><strong>Auto-Squareoff Fee:</strong> If an intraday position is not squared off before 3:15-3:25 PM, the broker's automated RMS squares it off, charging Rs 50 + GST per order.</li>
              <li><strong>Call &amp; Trade:</strong> Placing orders over the phone via customer care carries an extra Rs 50 + GST fee.</li>
              <li><strong>Margin Pledge &amp; Unpledge:</strong> Pledging shares or mutual funds for collateral margin typically costs Rs 20 to Rs 30 + GST per ISIN.</li>
            </ul>
            """
        },
        {
            "slug": "t-plus-zero-same-day-settlement-india-guide",
            "title": "T+0 Same-Day Settlement in Indian Equities: How It Works and What It Means for Investors",
            "description": "Explaining India's transition to optional T+0 settlement: how instant equity credit works on NSE and BSE and its benefits for retail liquidity.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "5 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              India became one of the first major global economies to pioneer T+1 rolling settlement for all equities.
              Now, SEBI has introduced an optional <strong>T+0 (same-day settlement)</strong> mechanism for a select basket of liquid securities.
            </p>

            <div class="section-title"><h2>1. Understanding T+0 vs T+1</h2></div>
            <p>
              Under standard T+1 settlement, when you sell shares on Monday, the sale proceeds become fully available
              for withdrawal into your bank account on Tuesday evening. Under T+0 settlement, trades executed before
              the cutoff time settle on the same trading day, providing instant liquidity to sellers and immediate
              share credit to buyers.
            </p>

            <div class="section-title"><h2>2. Investor Benefits and Market Architecture</h2></div>
            <ul>
              <li><strong>Zero Clearing Risk:</strong> Eliminates overnight counterparty risk between clearing corporations and broker members.</li>
              <li><strong>Capital Velocity:</strong> Retail investors can redeploy funds instantly without waiting for clearing cycle delays.</li>
              <li><strong>Future Roadmap:</strong> SEBI envisions a phased transition toward optional Instant Settlement using Unified Payments Interface (UPI) mechanisms.</li>
            </ul>
            """
        },
        {
            "slug": "how-to-pledge-shares-mutual-funds-for-margin",
            "title": "How to Pledge Shares and Mutual Funds for Trading Margin (Haircut &amp; Margin Rules)",
            "description": "A practical walkthrough on creating collateral margin by pledging equity holdings and liquid mutual funds for F&O trading in India.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "6 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Traders who hold long-term investments in equity shares or mutual funds can pledge these securities
              with their broker to generate trading margin, avoiding the need to keep idle cash in trading ledgers.
            </p>

            <div class="section-title"><h2>1. Margin Haircuts Explained</h2></div>
            <p>
              Clearing corporations assign a percentage discount (haircut) to pledged securities depending on their volatility:
            </p>
            <ul>
              <li><strong>Liquid Mutual Funds &amp; Overnight Funds:</strong> Low haircut (typically 10% to 15%).</li>
              <li><strong>Large-Cap Bluechips (Nifty 50):</strong> Moderate haircut (typically 15% to 20%).</li>
              <li><strong>Mid-Cap and Small-Cap Stocks:</strong> Higher haircut (25% to 50%).</li>
            </ul>

            <div class="section-title"><h2>2. The 50:50 Cash-Collateral Rule</h2></div>
            <p>
              For overnight Futures and Options positions, SEBI mandates that at least 50% of the required margin
              must be held in cash or cash-equivalent collateral (such as Liquid BeES or Government Securities).
              The remaining 50% can be funded through non-cash equity collateral.
            </p>
            """
        },
        {
            "slug": "sebi-algorithm-trading-retail-regulations",
            "title": "SEBI Algorithmic Trading Rules: What Retail Quant Traders Need to Know",
            "description": "Understanding the regulatory framework for automated trading, broker API access, risk controls, and compliance for algorithmic retail traders in India.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "7 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Algorithmic and API-based trading has grown exponentially among Indian retail traders.
              SEBI continues to formulate clear regulatory standards to ensure market integrity and investor protection.
            </p>

            <div class="section-title"><h2>1. Broker API Architecture</h2></div>
            <p>
              Discount brokers offer REST and WebSocket APIs (e.g., Zerodha Kite Connect, Angel One SmartAPI, Upstox API)
              allowing authorized trading clients to execute orders programmatically.
              Key requirements include:
            </p>
            <ul>
              <li>Mandatory Two-Factor Authentication (TOTP) for automated session generation.</li>
              <li>Exchange-level rate limiting on order placements and quote subscriptions.</li>
              <li>All orders routed through the broker's centralized Risk Management System (RMS) before hitting exchange matching engines.</li>
            </ul>

            <div class="card" style="margin-top:16px;padding:16px;border-left:4px solid var(--accent)">
              <p style="margin:0"><strong>Explore Platforms:</strong> Compare verified APIs, strategy builders, and institutional vendors on our
              <a href="/algo/" data-link>Algo Trading Platforms Directory</a>.</p>
            </div>
            """
        },
        {
            "slug": "how-to-check-ipo-allotment-status-online-guide",
            "title": "How to Check IPO Allotment Status Online: Link Intime, KFintech & Bigshare Guide",
            "description": "Step-by-step instructions for checking IPO allotment across all major registrars using PAN number, Application number, or DP Client ID.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "6 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              After bidding closes for an Initial Public Offering (IPO), the registrar takes 24 to 48 hours to finalize
              the <strong>Basis of Allotment</strong>. Retail investors can verify their allocation status online
              without waiting for bank debit SMS notifications.
            </p>

            <div class="section-title"><h2>1. Official Registrar Portals</h2></div>
            <p>Every IPO is managed by a SEBI-registered registrar responsible for validating bids and allocating shares:</p>
            <ul>
              <li><strong>Link Intime India:</strong> Handles major mainboard issues like Tata Tech, Honasa, and Mankind Pharma. Check at <a href="/ipo/allotment-status/">Allotment Status Hub</a>.</li>
              <li><strong>KFin Technologies:</strong> Registrar for mega-issues including LIC, Swiggy, Hyundai India, and Bajaj Housing Finance.</li>
              <li><strong>Bigshare Services:</strong> Primary registrar for high-growth SME and NSE Emerge issues.</li>
            </ul>

            <div class="section-title"><h2>2. Three Ways to Query Allotment</h2></div>
            <ol>
              <li><strong>PAN Mode (Recommended):</strong> Enter your 10-character Permanent Account Number. Fast, universal, and error-proof.</li>
              <li><strong>Application Number:</strong> Enter the bid application number generated on your broker app (Kite, Groww, Angel One).</li>
              <li><strong>DP / Client ID:</strong> Enter your 16-digit Beneficiary ID (NSDL DP ID + Client ID or CDSL 16-digit Demat Account number).</li>
            </ol>

            <div class="section-title"><h2>3. What Happens If You Are Not Allotted?</h2></div>
            <p>
              If your application is not selected in the computerized lottery, your bank will automatically unblock
              the UPI mandate funds within 24 to 48 hours of allotment finalization. If your funds remain blocked,
              you can quote the mandate Unique Mandate Number (UMN) to your banking support or file an enquiry with the registrar.
            </p>
            """
        },
        {
            "slug": "asba-vs-upi-ipo-application-rules",
            "title": "ASBA Net Banking vs UPI IPO Bidding: Limits, Success Rates and Rejection Causes",
            "description": "Comprehensive comparison of ASBA Net Banking vs UPI for IPO applications in India: which has higher success rates and how to avoid mandate rejections.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "7 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Indian retail investors have two primary routes to apply for IPOs: <strong>Bank ASBA</strong>
              (Application Supported by Blocked Amount) through net banking, and <strong>UPI-based ASBA</strong>
              via broker trading apps.
            </p>

            <div class="section-title"><h2>1. Key Differences at a Glance</h2></div>
            <ul>
              <li><strong>UPI Limit:</strong> Retail investors can apply for up to Rs 5 Lakh per IPO using UPI (raised from the earlier Rs 2 Lakh threshold).</li>
              <li><strong>Net Banking ASBA:</strong> Allows applications across all categories: Retail (up to Rs 2 Lakh), sNII (Rs 2 Lakh to Rs 10 Lakh), and bNII (above Rs 10 Lakh) without transaction limits.</li>
              <li><strong>Approval Latency:</strong> UPI mandates occasionally face gateway delays during peak bidding hours (3:00 PM to 5:00 PM on closing day). Net banking ASBA is instantaneous.</li>
            </ul>

            <div class="section-title"><h2>2. Common Causes of UPI Mandate Failures</h2></div>
            <ol>
              <li><strong>Third-Party Bank Account:</strong> SEBI strictly mandates that the Demat account holder's PAN must match the bank account PAN. Applications from spouse/parent accounts are rejected.</li>
              <li><strong>Late Authorization:</strong> The UPI mandate block request must be approved in your BHIM, Google Pay, or PhonePe app before 5:00 PM on the issue closing day.</li>
              <li><strong>Multiple Applications from Same PAN:</strong> Multiple retail bids under the same PAN in the same IPO are disqualified as duplicate applications.</li>
            </ol>
            """
        },
        {
            "slug": "sebi-registered-stock-brokers-verification-guide",
            "title": "How to Verify SEBI Registered Stock Brokers: Depository Roles, Audit Disclosures & Regulatory Lineage",
            "description": "Step-by-step audit guide to verifying any Indian stock broker or regional firm. Understand SEBI registration certificates, depository participant status, and complaint track records.",
            "category": "Blog & Guide",
            "category_badge": "badge-verified",
            "type": "BlogPosting",
            "read_time": "6 min read",
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Investors often encounter regional brokerage firms, boutique wealth managers, and corporate clearing members
              like <strong>Pankaj Mangaldas Securities</strong>, <strong>Absolute Broking</strong>, or <strong>Adroit Financial Services</strong>.
              Before transferring investment capital or opening a trading ledger, verifying an intermediary's official SEBI registration
              status and depository credentials is a critical safeguard.
            </p>

            <div class="section-title"><h2>1. Deciphering SEBI Registration Numbers</h2></div>
            <p>
              The Securities and Exchange Board of India (SEBI) issues alphanumeric registration certificates that indicate
              an intermediary's regulatory scope:
            </p>
            <ul>
              <li><strong>INZ Prefix (Stock Brokers):</strong> Signifies a certified trading member registered to execute transactions on stock and derivative exchanges (NSE, BSE, MCX). For example, Indiabulls Securities operates under SEBI Reg. <code>INZ000036136</code>, and Zerodha Broking under <code>INZ000031633</code>.</li>
              <li><strong>IN-DP Prefix (Depository Participants):</strong> Authorizes an entity to hold electronic securities in dematerialized form with National Securities Depository Limited (NSDL) or Central Depository Services India Limited (CDSL).</li>
              <li><strong>INA Prefix (Investment Advisers):</strong> Mandates strict fiduciary duty for fee-only advisory without accepting broker distribution commissions.</li>
              <li><strong>INH Prefix (Research Analysts):</strong> Certifies qualified entities authorized to issue stock recommendations and research reports.</li>
            </ul>

            <div class="section-title"><h2>2. How to Search the Registry on BrokerLens</h2></div>
            <p>
              BrokerLens maintains an indexed directory of every active SEBI registration across Indian capital markets.
              You can search any firm name or registration code directly:
            </p>
            <ul>
              <li>Explore the central <a href="/registry/">SEBI Registry Search</a> to verify registration status, registered corporate addresses, and validity timelines.</li>
              <li>Browse <a href="/brokers/">All Tracked Stock Brokers</a> to evaluate active client rankings, complaint frequency per 10,000 clients, and brokerage pricing.</li>
              <li>Compare brokers side by side on the <a href="/compare/">Broker Comparison Tool</a>.</li>
            </ul>

            <div class="section-title"><h2>3. Evaluating Broker Safety and Financial Health</h2></div>
            <p>
              Beyond the registration certificate, assess the following primary disclosures:
            </p>
            <ol style="line-height:1.7;margin-bottom:20px">
              <li><strong>Active Client Trend:</strong> Check monthly active client counts published by NSE to determine whether client participation is expanding or contracting.</li>
              <li><strong>Complaint Ratio:</strong> Inspect the number of investor complaints received and resolved relative to total active clients. Ratios below 5 per 10,000 clients indicate robust operational handling.</li>
              <li><strong>Custody Protection:</strong> Under SEBI circulars, all client funds must be settled back to the primary bank account on the first Friday of each month or quarter (Quarterly Settlement of Funds).</li>
            </ol>

            <div class="card" style="margin-top:20px;padding:16px;border-left:4px solid var(--accent)">
              <p style="margin:0"><strong>Research Intermediaries:</strong> Audit regulatory lineages on the
              <a href="/registry/" data-link>SEBI Registry</a>, discover tailored platforms with the
              <a href="/find-broker/" data-link>Broker Matchmaker</a>, or review our independent
              <a href="/editorial-policy/" data-link>Editorial Policy</a>.</p>
            </div>
            """
        }
    ]

    for b in blogs_data:
        b["date"] = today_iso
        b["date_str"] = today_str
        articles.append(b)

    # =========================================================================
    # 4. EMPIRICAL RESEARCH & INDUSTRY ARTICLES
    # =========================================================================
    research_items = [
        {
            "slug": "stock-price-target-analysis-valuation-guide",
            "title": "How to Analyze Share Price Targets: Valuation Multiples, P/E Ratios and What-If Calculators",
            "description": "Learn how institutional analysts evaluate equity valuations. Understand P/E ratios, 52-week price ranges, and test custom compounding scenarios with mathematical what-if calculators.",
            "category": "Research Article",
            "category_badge": "badge-verified",
            "type": "Article",
            "read_time": "7 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Retail search volume across Indian equities frequently centers on queries like "share price target 2026" or
              "target for 2030" for high-momentum stocks such as <a href="/stock/cupid/">Cupid</a>,
              <a href="/stock/pashupati/">Pashupati Cotspin</a>, <a href="/stock/aparinds/">Apar Industries</a>,
              <a href="/stock/jaykay/">Jaykay Enterprises</a>, and <a href="/stock/shantigold/">Shanti Gold</a>.
              While internet forums often publish speculative year-by-year numbers, disciplined investors evaluate equity
              projections through corporate fundamentals, historical trading ranges, and mathematical compounding.
            </p>

            <div class="section-title"><h2>1. What Is a Share Price Target?</h2></div>
            <p>
              A legitimate share price target published by a SEBI-registered research analyst (RA) or institutional brokerage
              represents an estimated fair value based on detailed mathematical models:
            </p>
            <ul>
              <li><strong>Discounted Cash Flow (DCF):</strong> Projecting future free cash flows discounted back to present value using the company's weighted average cost of capital (WACC).</li>
              <li><strong>Relative Valuation (Price-to-Earnings):</strong> Multiplying projected earnings per share (EPS) by a justified sector P/E multiple.</li>
              <li><strong>Enterprise Value to EBITDA (EV/EBITDA):</strong> Used extensively for capital-intensive sectors like manufacturing, infrastructure, and utilities.</li>
            </ul>
            <p>
              Every target is inherently contingent on assumptions regarding revenue growth, margin stability, interest rates, and macro cycles.
              BrokerLens publishes no speculative forecasts or analyst price targets; all figures displayed on stock profiles reflect
              primary daily trading disclosures from the National Stock Exchange (NSE).
            </p>

            <div class="section-title"><h2>2. Analyzing High-Interest Stocks on BrokerLens</h2></div>
            <p>
              When evaluating companies with significant retail search interest, examine the factual metrics already on file:
            </p>
            <div class="table-scroll" style="margin:16px 0">
              <table class="data">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th>Ticker</th>
                    <th>Trading Data &amp; Tools</th>
                    <th>Analysis Focus</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Cupid Limited</strong></td>
                    <td>CUPID</td>
                    <td><a href="/stock/cupid/">Cupid Share Price &amp; Calculator &rarr;</a></td>
                    <td>FMCG &amp; healthcare manufacturing, export contracts, dividend track record</td>
                  </tr>
                  <tr>
                    <td><strong>Pashupati Cotspin</strong></td>
                    <td>PASHUPATI</td>
                    <td><a href="/stock/pashupati/">Pashupati Cotspin Price &amp; Calculator &rarr;</a></td>
                    <td>Textile spinning capacity, cotton price volatility, domestic demand</td>
                  </tr>
                  <tr>
                    <td><strong>Apar Industries</strong></td>
                    <td>APARINDS</td>
                    <td><a href="/stock/aparinds/">Apar Industries Price &amp; Calculator &rarr;</a></td>
                    <td>Conductor manufacturing, power transmission capex, transformer oils</td>
                  </tr>
                  <tr>
                    <td><strong>Jaykay Enterprises</strong></td>
                    <td>JAYKAY</td>
                    <td><a href="/stock/jaykay/">Jaykay Enterprises Price &amp; Calculator &rarr;</a></td>
                    <td>Digital tech diversification, 3D printing, corporate restructuring</td>
                  </tr>
                  <tr>
                    <td><strong>Shanti Gold</strong></td>
                    <td>SHANTIGOLD</td>
                    <td><a href="/stock/shantigold/">Shanti Gold Price &amp; Calculator &rarr;</a></td>
                    <td>Gems &amp; jewellery retail, bullion import duty impacts, festive season sales</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="section-title"><h2>3. The What-If Calculator: Arithmetic on Your Assumptions</h2></div>
            <p>
              Instead of accepting unverified third-party targets, BrokerLens provides an interactive
              <strong>What-If Price Calculator</strong> on every NSE equity page (as well as dedicated tools on the
              <a href="/calculators/">Financial Calculators</a> hub).
            </p>
            <p>
              The what-if engine takes the verified last closing price from NSE bhavcopy, and compounds it at an annual growth
              rate of your own choosing over 1 to 30 years:
            </p>
            <div class="card" style="padding:14px;background:var(--bg-raised);margin:12px 0">
              <code>Future Value = Starting Price &times; (1 + Annual Growth Rate)<sup>Years</sup></code>
            </div>
            <p>
              For example, if an equity closed at Rs 100 and you test an 8%% CAGR assumption over 5 years, the arithmetic yields
              Rs 146.93. This gives investors a clear reality check on whether an internet target implies an unrealistic 50%% or 80%%
              annual compounding rate that fundamentals cannot support.
            </p>

            <div class="section-title"><h2>4. Transaction Charges &amp; Demat Setup</h2></div>
            <p>
              Before executing trades based on any target analysis, factor in statutory turnover charges (STT, GST, SEBI turnover fees,
              and exchange transaction fees). Compare exact transaction costs using the
              <a href="/trade-costs/">Stock Trade Cost Calculator</a> and open an account with verified discount brokers:
            </p>
            <div style="display:flex;flex-wrap:wrap;gap:10px;margin:16px 0">
              <a href="https://indiabullssecurities.onelink.me/Kaqz/brokerlens" target="_blank" rel="sponsored noopener" class="btn btn-primary small">Open Indiabulls Demat (Rs 0 Delivery) &rarr;</a>
              <a href="https://zerodha.com/open-account?c=ZE5729" target="_blank" rel="noopener sponsored" class="btn btn-outline small">Open Zerodha Kite Account &rarr;</a>
            </div>
            """
        },
        {
            "slug": "zerodha-vs-groww-active-clients-market-share-2026",
            "title": "Zerodha vs Groww in 2026: Active Clients, Brokerage Charges and Platform Architecture",
            "description": "An empirical comparison of India's two largest discount stock brokers using primary NSE client data, SEBI complaint rates, and trading charges.",
            "category": "Research Article",
            "category_badge": "badge-verified",
            "type": "TechArticle",
            "read_time": "9 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              The battle for dominance in Indian retail broking is led by two tech-first powerhouses:
              <strong>Groww</strong> and <strong>Zerodha</strong>. Together, they account for over 45%
              of total active retail trading accounts in India.
            </p>
            <div class="section-title"><h2>Key Empirical Metrics</h2></div>
            <p>Comparing both firms on verified regulatory and operational metrics:</p>
            <ul>
              <li><strong>Active Clients:</strong> Groww leads with over 1.35 Crore active clients, propelled by seamless onboarding; Zerodha maintains over 79 Lakh active investors with higher portfolio retention.</li>
              <li><strong>Delivery Brokerage:</strong> Zerodha charges flat Rs 0 (zero brokerage) on equity delivery trades. Groww charges 0.05% or Rs 20 per executed order.</li>
              <li><strong>F&amp;O Charges:</strong> Both brokers offer competitive flat Rs 20 pricing for Futures and Options contracts.</li>
              <li><strong>Mutual Funds:</strong> Both platforms provide 100% direct mutual funds with zero distributor commissions.</li>
            </ul>
            <p>Read the full head-to-head breakdown on our dedicated <a href="/compare/zerodha-vs-groww/" data-link>Zerodha vs Groww comparison page</a>.</p>
            """
        },
        {
            "slug": "direct-vs-regular-mutual-funds-compounding-cost-study",
            "title": "Direct vs Regular Mutual Funds: How Much Money Do Indian Investors Save Over 15 Years?",
            "description": "Mathematical proof of expense ratio compounding: why switching to Direct mutual funds saves up to Rs 4-8 Lakhs on an ordinary monthly SIP.",
            "category": "Research Article",
            "category_badge": "badge-verified",
            "type": "TechArticle",
            "read_time": "8 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              In mutual fund investing, expense ratio is often treated as an afterthought. However,
              the difference of <strong>1.0% to 1.5%</strong> between Regular plans and Direct plans
              compounds into substantial wealth destruction over long horizons.
            </p>
            <div class="section-title"><h2>The Compounding Math</h2></div>
            <p>
              Consider a disciplined investor contributing Rs 10,000 per month for 15 years at an expected 12% annualized return:
            </p>
            <ul>
              <li><strong>Direct Plan (0.7% Expense Ratio):</strong> Final corpus accumulates to approximately <strong>Rs 50.45 Lakhs</strong>.</li>
              <li><strong>Regular Plan (1.9% Expense Ratio):</strong> Final corpus accumulates to approximately <strong>Rs 43.80 Lakhs</strong>.</li>
              <li><strong>Net Wealth Loss to Intermediary Commissions:</strong> Over <strong>Rs 6.65 Lakhs</strong>.</li>
            </ul>
            <p>
              Explore our <a href="/calculators/sip/" data-link>SIP Calculator</a> and review direct mutual fund platforms to secure higher net compound growth.
            </p>
            """
        },
        {
            "slug": "discount-vs-full-service-brokers-true-cost-audit",
            "title": "Discount Brokers vs Traditional Full-Service Brokers: Comprehensive 5-Year Cost Audit",
            "description": "Analyzing lifetime costs across 3-in-1 bank brokers and discount brokers for active traders and passive equity investors.",
            "category": "Research Article",
            "category_badge": "badge-verified",
            "type": "TechArticle",
            "read_time": "10 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              A comprehensive financial model evaluating the true cumulative expense difference between
              flat discount brokerage and percentage-based full-service accounts across five years of investing.
            </p>

            <div class="section-title"><h2>The Cost Delta Over 5 Years</h2></div>
            <p>
              For an active investor conducting 4 delivery trades and 6 derivative trades per month:
            </p>
            <ul>
              <li><strong>Discount Brokerage Total (5 Years):</strong> Approximately Rs 14,400 in direct brokerage fees.</li>
              <li><strong>Full-Service Brokerage Total (5 Years):</strong> Between Rs 65,000 and Rs 1,40,000 depending on contract values and turnover.</li>
              <li><strong>Total Cost Savings:</strong> Over Rs 50,000 retained directly in investor portfolios.</li>
            </ul>

            <div class="card" style="margin-top:16px;padding:16px;border-left:4px solid var(--accent)">
              <p style="margin:0"><strong>Audit Your Costs:</strong> Run your exact trading portfolio through our
              <a href="/calculator/" data-link>Custom Brokerage Calculator</a> to calculate your exact annual fees.</p>
            </div>
            """
        },
        {
            "slug": "stt-hike-impact-retail-options-traders",
            "title": "STT Hike on Futures and Options: Impact on Retail Break-Even and Scalping Costs",
            "description": "Empirical breakdown of Securities Transaction Tax (STT) changes on options selling and futures contracts and their effects on intraday trading spreads.",
            "category": "Research Article",
            "category_badge": "badge-verified",
            "type": "TechArticle",
            "read_time": "7 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Regulatory adjustments to Securities Transaction Tax (STT) have structurally shifted the cost
              of carry for retail derivative participants on the National Stock Exchange.
            </p>

            <div class="section-title"><h2>1. Current STT Rates on Equity Derivatives (from April 1, 2026)</h2></div>
            <p>Union Budget 2026 raised STT on derivatives for transactions entered into on or after April 1, 2026:</p>
            <ul>
              <li><strong>Options Premium Selling:</strong> STT increased from 0.1% to <strong>0.15%</strong> of the option premium on the sell side.</li>
              <li><strong>Futures Contracts:</strong> STT increased from 0.02% to <strong>0.05%</strong> of the traded price on the sell side.</li>
              <li><strong>Exercised Options:</strong> STT increased from 0.125% to <strong>0.15%</strong> of the intrinsic value.</li>
            </ul>
            <p>Equity delivery (0.1% on buy and sell) and intraday equity (0.025% on sell) are unchanged.
              This was the second increase in two years: from October 1, 2024, options premium STT had already
              risen from 0.0625% to 0.1% and futures from 0.0125% to 0.02%.</p>
            <p>Worked example: selling 65 Nifty option units at Rs 140 (Rs 9,100 premium) now attracts Rs 13.65 of STT,
              up from Rs 9.10. See the <a href="/trade-costs/" data-link>trade cost hub</a> for full roundtrip breakdowns.</p>

            <div class="section-title"><h2>2. Scalper Breakeven Implications</h2></div>
            <p>
              High-frequency option scalpers who trade for small 1-2 point price increments face tighter profit margins.
              Ensuring optimal execution speeds and zero ancillary charges across brokers becomes paramount for long-term viability.
            </p>
            """
        },
        {
            "slug": "sebi-new-index-derivatives-fo-framework",
            "title": "SEBI New Index Derivatives Framework: Lot Sizes, Expiries and Retail Margin Impact",
            "description": "Comprehensive guide to SEBI's 6-point index derivative regulatory framework: contract size increase to Rs 15-20 Lakh, single weekly expiry, and upfront option premiums.",
            "category": "Investor Guide",
            "category_badge": "badge-verified",
            "type": "Article",
            "read_time": "8 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              To curb excessive retail speculation in index futures and options (F&O), SEBI introduced a phased
              six-measure framework designed to elevate systemic resilience and align contract sizes with investor risk profiles.
            </p>

            <div class="section-title"><h2>1. Contract Size Elevation to Rs 15 Lakh - Rs 20 Lakh</h2></div>
            <p>
              The minimum contract value for index derivatives was raised from the historical Rs 5 Lakh band to
              between Rs 15 Lakh and Rs 20 Lakh. For Nifty and Bank Nifty contracts, exchange lot sizes have been
              recalibrated to ensure minimum entry margin thresholds reflect higher capital requirements.
            </p>

            <div class="section-title"><h2>2. Rationalization of Weekly Expiries</h2></div>
            <p>
              Each stock exchange (NSE and BSE) is now permitted to offer weekly derivative contracts for only one
              benchmark index. For example, NSE retained Nifty 50 weekly options while discontinuing Bank Nifty / FinNifty
              weekly contracts, dramatically reducing intra-week volatility clustering.
            </p>

            <div class="section-title"><h2>3. Upfront Collection of Option Buying Premiums</h2></div>
            <p>
              Brokers must collect 100% of client option premiums upfront on trade date (T+0). Intraday leverage
              or collateral adjustments against unpaid option purchases are prohibited, preventing negative equity spikes.
            </p>

            <div class="section-title"><h2>4. Removal of Calendar Spread Treatment on Expiry Day</h2></div>
            <p>
              Margin benefits previously afforded to calendar spread positions expiring on that trade day are discontinued,
              requiring independent margin coverage for legs with same-day settlement risk.
            </p>
            """
        },
        {
            "slug": "true-to-label-exchange-charges-broker-impact",
            "title": "True-to-Label Charges: How SEBI's Uniform Tariff Mandate Transformed Broker Pricing",
            "description": "In-depth study on SEBI's true-to-label circular eliminating slab-based exchange turnover rebates and standardizing brokerage fee structures in India.",
            "category": "Research Article",
            "category_badge": "badge-verified",
            "type": "TechArticle",
            "read_time": "6 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              SEBI's landmark 'True-to-Label' directive mandated Market Infrastructure Institutions (MIIs) to charge
              uniform transaction fees regardless of trading volume, putting an end to retrospective volume rebates.
            </p>

            <div class="section-title"><h2>1. The End of Slab-Based Rebates</h2></div>
            <p>
              Previously, exchanges charged discount brokers tiered rates based on cumulative monthly volume (e.g. 0.0027% for mega volumes vs 0.0035% baseline). Brokers charged clients the higher rate and pocketed the rebate difference as high-margin ancillary revenue.
            </p>

            <div class="section-title"><h2>2. Uniform Exchange Rates (0.00297%)</h2></div>
            <p>
              The NSE and BSE standardized equity cash and derivative turnover rates at flat, true-to-label percentages (NSE cash at 0.00297%). Any charge collected by a broker under the exchange fee head must match the exact debit levied by the clearing corporation rupee-for-rupee.
            </p>

            <div class="section-title"><h2>3. Impact on Broker Fee Models</h2></div>
            <p>
              With rebate revenue eliminated, brokers adapted by slightly adjusting equity delivery pricing, Demat account opening fees, or introducing flat API access subscriptions while preserving core zero-brokerage delivery models.
            </p>
            """
        },
        {
            "slug": "how-to-transfer-shares-between-demat-accounts-online",
            "title": "How to Transfer Shares Between Demat Accounts Online via CDSL Easiest & NSDL Speed-e",
            "description": "Step-by-step guide to transferring equity shares and mutual funds between Zerodha, Groww, Angel One, and other brokers without physical DIS slips.",
            "category": "Investor Guide",
            "category_badge": "badge-verified",
            "type": "Article",
            "read_time": "7 min read",
            "date": today_iso,
            "date_str": today_str,
            "body_html": """
            <p class="lead" style="font-size:16px;line-height:1.6;color:var(--text)">
              Moving your stock portfolio or mutual funds between brokers in India no longer requires paper Delivery
              Instruction Slips (DIS). Investors can complete secure online inter-depository transfers in minutes.
            </p>

            <div class="section-title"><h2>1. CDSL Easiest Online Transfer (CDSL to CDSL / NSDL)</h2></div>
            <ol>
              <li>Register for <strong>CDSL Easiest</strong> using your 16-digit Demat Account BOID.</li>
              <li>Add your destination broker's Demat BOID as a 'Trusted Account'.</li>
              <li>Submit the transaction by selecting the ISIN, share quantity, and execution date.</li>
              <li>Authenticate the transfer using your CDSL 6-digit TPIN and mobile OTP.</li>
            </ol>

            <div class="section-title"><h2>2. NSDL Speed-e Transfer (NSDL to NSDL / CDSL)</h2></div>
            <ol>
              <li>Access the NSDL Speed-e portal and register with your DP ID and Client ID.</li>
              <li>Enter transfer details under 'Inter-Depository Transfer' or 'Off-Market Transfer'.</li>
              <li>Authenticate using digital signature token or Aadhaar e-Sign.</li>
            </ol>

            <div class="section-title"><h2>3. Capital Gains and Off-Market Taxation</h2></div>
            <p>
              Transferring shares between two Demat accounts held by the <strong>same PAN</strong> is not considered a transfer of title and attracts zero capital gains tax. Always update the purchase price / original acquisition date on your destination broker's portal to ensure accurate future capital gains reporting.
            </p>
            """
        }
    ]

    for item in research_items:
        articles.append(item)

    # The 10 autopilot "share price target" guides (autopilot_keyword_engine) are
    # retired: AI-written, unverified claims about small caps ("3D printing pivot",
    # "global partnerships"), openly written for search volume, under a byline
    # claiming a fact check that never happened. Each now 308s to the page it
    # was about (vercel.json); get_autopilot_articles() is kept only for history.

    for a in articles:
        if a.get("body_html"):
            a["read_time"] = _compute_read_time(a["body_html"])

    return articles


def _ibsl_news_banner():
    """The sponsored IBSL banner for article pages. Imported lazily because publish.py imports this
    module; when this file runs on its own (no publish module) the page simply has no banner."""
    try:
        from .publish import ibslBanner_html
        return ibslBanner_html("wide", "news")
    except Exception:
        return ""


def write_news_suite(ingest_data, site_url="https://www.brokerlens.in"):
    """Compiles and writes all news articles, blogs, the hub, and feeds."""
    from .publish import (
        _REGISTRY_PAGE_HEAD, _REGISTRY_PAGE_FOOT, _breadcrumb, _write_text
    )

    articles = generate_news_corpus(ingest_data, site_url)
    try:
        with open(NEWS_DATES_PATH, encoding="utf-8") as fh:
            registry = json.load(fh).get("first_published") or {}
    except (OSError, ValueError):
        registry = {}
    today_iso = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    registry = stable_article_dates(articles, today_iso, registry)
    with open(NEWS_DATES_PATH, "w", encoding="utf-8") as fh:
        json.dump({"note": "First-published date of each evergreen news slug; see news_engine.stable_article_dates.",
                   "first_published": dict(sorted(registry.items()))}, fh, indent=1)
        fh.write("\n")
    dest_base = os.path.join(ROOT, "site", "news")
    os.makedirs(dest_base, exist_ok=True)
    now = datetime.datetime.now(datetime.timezone.utc)
    written_count = 0

    # 1. Write Individual Article & Blog Pages
    for art in articles:
        slug = art["slug"]
        canon = "%s/news/%s/" % (site_url, slug)
        title = "%s | BrokerLens" % art["title"]
        desc = art["description"]
        schema_type = art.get("type", "NewsArticle")
        crumb_html, crumb_jsonld = _breadcrumb([
            ("BrokerLens", "/"), ("News & Insights", "/news/"), (art["title"], None)
        ])

        jsonld = {
            "@context": "https://schema.org",
            "@graph": [
                {
                    "@type": schema_type,
                    "headline": art["title"],
                    "description": desc,
                    "image": [
                        "%s/assets/img/ads/ibsl-wide-2000x500.jpg" % site_url
                    ],
                    "url": canon,
                    "datePublished": art["date"],
                    "dateModified": art["date"],
                    "mainEntityOfPage": canon,
                    "author": {
                        "@type": "Organization",
                        "name": "BrokerLens Financial Research Desk",
                        "url": "%s/about" % site_url
                    },
                    "publisher": {
                        "@type": "Organization",
                        "name": "BrokerLens",
                        "logo": {"@type": "ImageObject", "url": "%s/apple-touch-icon.png" % site_url}
                    }
                },
                crumb_jsonld
            ]
        }

        # High-converting affiliate card inside article
        affiliate_html = """
        <div class="affiliate-banner-row" style="margin:32px 0 20px 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:20px">
          <!-- Zerodha Leveled-up Banner -->
          <div class="card aff-article-card aff-card-zerodha">
            <div>
              <div class="row-between" style="align-items:center;margin-bottom:12px">
                <div style="display:flex;align-items:center;gap:10px">
                  <img src="/assets/img/partners/zerodha.svg" alt="Zerodha Kite" height="24" style="height:24px;width:auto;display:block">
                </div>
                <div style="display:flex;gap:6px;align-items:center">
                  <span class="badge badge-verified" style="font-size:11px">Direct Onboarding</span>
                  <span class="badge" style="font-size:11px;background:rgba(56,126,209,0.12);color:#387ED1;border:1px solid rgba(56,126,209,0.25)">#1 Discount Broker</span>
                </div>
              </div>
              <h3 style="margin:0 0 6px 0;font-size:16px;font-weight:700;color:var(--text);line-height:1.35">Zero Brokerage on Delivery &amp; Direct Mutual Funds</h3>
              <p class="xs muted" style="margin:0 0 12px 0;line-height:1.5">India's pioneering tech-first investment platform. Institutional-grade Kite charts, lightning-fast execution, and zero debt risk.</p>
              
              <div class="aff-chips-grid">
                <div class="aff-chip">
                  <span class="aff-chip-label">Equity Delivery</span>
                  <span class="aff-chip-val" style="color:var(--up)">₹0 Free</span>
                </div>
                <div class="aff-chip">
                  <span class="aff-chip-label">Intraday &amp; F&amp;O</span>
                  <span class="aff-chip-val">Flat ₹20 / order</span>
                </div>
                <div class="aff-chip">
                  <span class="aff-chip-label">Mutual Funds &amp; IPO</span>
                  <span class="aff-chip-val" style="color:var(--up)">₹0 Commission</span>
                </div>
                <div class="aff-chip">
                  <span class="aff-chip-label">Complaint Ratio</span>
                  <span class="aff-chip-val" style="color:var(--accent)">1.62 / 10k (Lowest)</span>
                </div>
              </div>
            </div>
            <div>
              <a class="btn-aff-zerodha" href="https://zerodha.com/open-account?c=ZE5729" target="_blank" rel="sponsored nofollow noopener">
                <span>Open Zerodha Account</span>
                <span aria-hidden="true">&rarr;</span>
              </a>
              <div class="aff-trust-note">
                <span style="color:var(--up);display:inline-flex;align-items:center"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></span>
                <span>100% Digital e-KYC in 5 Mins &middot; SEBI Reg: INZ000031633</span>
              </div>
            </div>
          </div>

          <!-- Indiabulls Securities Partner Card -->
          <div class="card aff-article-card aff-card-ibsl">
            <div>
              <div class="row-between" style="align-items:center;margin-bottom:12px">
                <div style="font-weight:700;font-size:17px;color:var(--text);letter-spacing:-0.01em">
                  Indiabulls Securities
                </div>
                <div style="display:flex;gap:6px;align-items:center">
                  <span class="badge badge-verified" style="font-size:11px">Zero Delivery</span>
                  <span class="badge" style="font-size:11px;background:rgba(47,74,143,0.12);color:var(--accent);border:1px solid rgba(47,74,143,0.25)">SEBI Listed Legacy</span>
                </div>
              </div>
              <h3 style="margin:0 0 6px 0;font-size:16px;font-weight:700;color:var(--text);line-height:1.35">Zero Brokerage on Delivery &amp; Flat Rs 11 F&amp;O</h3>
              <p class="xs muted" style="margin:0 0 12px 0;line-height:1.5">Trade equities and derivatives with India's pioneering broker. Backed by 20+ years of institutional heritage and transparent pricing.</p>
              
              <div class="aff-chips-grid">
                <div class="aff-chip">
                  <span class="aff-chip-label">Equity Delivery</span>
                  <span class="aff-chip-val" style="color:var(--up)">Rs 0 Free</span>
                </div>
                <div class="aff-chip">
                  <span class="aff-chip-label">Intraday &amp; F&amp;O</span>
                  <span class="aff-chip-val" style="color:var(--up)">Flat Rs 11 / order</span>
                </div>
                <div class="aff-chip">
                  <span class="aff-chip-label">Account Opening</span>
                  <span class="aff-chip-val" style="color:var(--up)">Rs 0 Free</span>
                </div>
                <div class="aff-chip">
                  <span class="aff-chip-label">Heritage</span>
                  <span class="aff-chip-val" style="color:var(--accent)">20+ Years Trusted</span>
                </div>
              </div>
            </div>
            <div>
              <a class="btn-aff-ibsl" href="https://indiabullssecurities.onelink.me/Kaqz/brokerlens" target="_blank" rel="sponsored noopener">
                <span>Open Free Demat Account</span>
                <span aria-hidden="true">&rarr;</span>
              </a>
              <div class="aff-trust-note">
                <span style="color:var(--up);display:inline-flex;align-items:center"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></span>
                <span>SEBI Reg: INZ000036136 &middot; DP: IN-DP-423-2019</span>
              </div>
            </div>
          </div>
        </div>
        """

        body = _REGISTRY_PAGE_HEAD % {
            "title": _esc(title), "description": _esc(desc),
            "canonical": _esc(canon), "jsonld": json.dumps(jsonld, ensure_ascii=False)
        }
        body += (
            crumb_html
            + '<div class="row-wrap" style="gap:8px;margin-bottom:12px;align-items:center">'
            + '<span class="badge %s">%s</span>' % (art.get("category_badge", "badge-verified"), _esc(art.get("category", "News")))
            + '<span class="xs muted">&middot; Published %s</span>' % _esc(art.get("date_str", ""))
            + '<span class="xs muted">&middot; %s</span></div>' % _esc(art.get("read_time", "4 min read"))
            + '<h1 style="margin-top:0;font-size:var(--fs-2xl);letter-spacing:-0.02em;line-height:1.25">%s</h1>' % _esc(art["title"])
            + '<div class="card" style="margin:16px 0 20px 0;padding:14px 18px;background:var(--bg-raised);border-left:3px solid var(--accent);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px">'
            + '<div style="display:flex;align-items:center;gap:10px">'
            + '<div style="width:34px;height:34px;border-radius:50%;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px">BL</div>'
            + '<div>'
            + '<div style="font-weight:600;font-size:13px">BrokerLens</div>'
            # Plain description of how these pages are made. The old line claimed
            # a fact check and verification of automatically generated text that no one
            # had checked; that is not a claim this site can make.
            + '<div class="xs muted">Generated from NSE, BSE and SEBI public data. Not investment advice.</div>'
            + '</div>'
            + '</div>'
            + '<div class="xs"><a href="/editorial-policy/" style="color:var(--accent);text-decoration:none;font-weight:600">Editorial Guidelines &rarr;</a></div>'
            + '</div>'
            + '<div class="card" style="margin-top:20px;padding:28px;line-height:1.7">%s</div>' % _inject_mid_article_breaks(art["body_html"])
            + _ibsl_news_banner()
            + '<p class="xs faint" style="margin-top:12px">Editorial Integrity: BrokerLens does not accept payment to alter factual analyses. Sponsored placements are labelled and do not affect any data, ranking or analysis. Read our <a href="/editorial-policy/">Editorial Policy</a> and <a href="/methodology/">Methodology</a>.</p>'
            + affiliate_html
            + '<div style="margin-top:24px"><a class="btn btn-sm" href="/news/" data-link>&larr; Back to all News, Blogs &amp; Market Insights</a></div>'
            + '<aside class="mobile-sticky-lead" aria-label="Sponsored account opening">'
            + '<div style="font-size:12px;font-weight:600;color:var(--text);line-height:1.3">'
            + '<span>Zero Delivery Brokerage &amp; Flat Rs 11 F&amp;O</span>'
            + '<div class="xs faint" style="font-weight:400">Indiabulls Securities &middot; Free Demat</div>'
            + '</div>'
            + '<a class="btn btn-primary btn-sm" href="https://indiabullssecurities.onelink.me/Kaqz/brokerlens" target="_blank" rel="sponsored noopener" style="font-size:11px;padding:6px 12px;white-space:nowrap;font-weight:600">Open Demat &rarr;</a>'
            + '</aside>'
        )
        body += _REGISTRY_PAGE_FOOT % {
            "source_note": "Facts are derived from National Stock Exchange (NSE) and SEBI public regulatory filings."
        }

        art_dir = os.path.join(dest_base, slug)
        os.makedirs(art_dir, exist_ok=True)
        _write_text(os.path.join(art_dir, "index.html"), body)
        written_count += 1

    # 2. Write /news/ Hub
    hub_canon = "%s/news/" % site_url
    hub_title = "Market News, Blogs, IPO Bulletins & Research | BrokerLens"
    hub_desc = "Automated real-time stock market news, investor educational blogs, live IPO bidding dispatches, and broker empirical research."
    crumb_html, crumb_jsonld = _breadcrumb([("BrokerLens", "/"), ("News & Insights", None)])
    hub_jsonld = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "CollectionPage",
                "name": hub_title,
                "url": hub_canon,
                "description": hub_desc
            },
            crumb_jsonld
        ]
    }

    # Category filters for the hub
    categories = ["All", "Market News", "IPO Bulletin", "Blog & Guide", "Research Article"]
    filter_tabs_html = '<div class="row-wrap" style="gap:8px;margin:20px 0" id="news-filter-tabs">'
    for cat in categories:
        active_cls = "btn-primary" if cat == "All" else ""
        filter_tabs_html += '<button class="btn btn-sm %s news-tab-btn" data-cat="%s">%s</button>' % (
            active_cls, _esc(cat), _esc(cat)
        )
    filter_tabs_html += '</div>'

    cards_html = "".join(
        '<a class="card card-interactive news-article-card" href="/news/%s/" data-category="%s" style="display:flex;flex-direction:column;height:100%%">'
        '<div class="row-wrap" style="gap:6px;margin-bottom:8px;align-items:center">'
        '<span class="badge %s">%s</span>'
        '<span class="xs muted">&middot; %s</span>'
        '<span class="xs muted">&middot; %s</span></div>'
        '<h3 style="font-size:16px;margin-bottom:8px;font-weight:650;color:var(--text);line-height:1.35">%s</h3>'
        '<p class="small muted" style="line-height:1.5;margin-bottom:12px;flex:1 0 auto">%s</p>'
        '<div class="row" style="color:var(--accent-text);font-size:12px;font-weight:600;margin-top:auto">'
        'Read Dispatch <span class="arr">&rarr;</span></div></a>'
        % (
            _esc(a["slug"]),
            _esc(a.get("category", "News")),
            a.get("category_badge", "badge-verified"),
            _esc(a.get("category", "News")),
            _esc(a.get("date_str", "")),
            _esc(a.get("read_time", "4 min read")),
            _esc(a["title"]),
            _esc(a["description"])
        )
        for a in articles
    )

    hub_body = _REGISTRY_PAGE_HEAD % {
        "title": _esc(hub_title), "description": _esc(hub_desc),
        "canonical": _esc(hub_canon), "jsonld": json.dumps(hub_jsonld, ensure_ascii=False)
    }
    hub_body += (
        crumb_html
        + '<div class="hero-spotlight">'
        + '<div class="pill-tag accent" style="margin-bottom:12px"><span class="pill-dot" aria-hidden="true"></span> Real-Time Intelligence &amp; Research</div>'
        + '<h1>Market News, Blogs, IPO Bulletins &amp; Research</h1>'
        + '<p class="lead">Automated, data-backed market wraps, investor educational guides, live IPO bidding updates, and investigative broker research direct from exchange disclosures.</p>'
        + '</div>'
        + filter_tabs_html
        + '<div class="grid g2" id="news-cards-grid">%s</div>' % cards_html
        + """
        <script>
        document.querySelectorAll('.news-tab-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            document.querySelectorAll('.news-tab-btn').forEach(b => b.classList.remove('btn-primary'));
            btn.classList.add('btn-primary');
            const cat = btn.getAttribute('data-cat');
            document.querySelectorAll('.news-article-card').forEach(card => {
              if (cat === 'All' || card.getAttribute('data-category') === cat) {
                card.style.display = 'flex';
              } else {
                card.style.display = 'none';
              }
            });
          });
        });
        </script>
        """
    )
    hub_body += _REGISTRY_PAGE_FOOT % {
        "source_note": "Market intelligence compiled from primary NSE, BSE, and SEBI disclosures."
    }
    _write_text(os.path.join(dest_base, "index.html"), hub_body)

    # 3. Write Client-Side JSON API Feed (`site/data/news.json`)
    json_feed_data = {
        "generated_at": now.isoformat(),
        "total_articles": len(articles),
        "articles": [
            {
                "slug": a["slug"],
                "title": a["title"],
                "description": a["description"],
                "date": a["date"],
                "date_str": a["date_str"],
                "category": a.get("category", "News"),
                "category_badge": a.get("category_badge", "badge-verified"),
                "read_time": a.get("read_time", "4 min read"),
            }
            for a in articles
        ]
    }
    data_dir = os.path.join(ROOT, "site", "data")
    os.makedirs(data_dir, exist_ok=True)
    _write_text(os.path.join(data_dir, "news.json"), json.dumps(json_feed_data, ensure_ascii=False, indent=2))

    # 4. Write RSS 2.0 Feed (`site/feed.xml`)
    items_xml = "".join(
        """<item>
          <title>%s</title>
          <link>%s/news/%s/</link>
          <guid>%s/news/%s/</guid>
          <pubDate>%s</pubDate>
          <description>%s</description>
        </item>""" % (
            _esc(a["title"]), site_url, _esc(a["slug"]),
            site_url, _esc(a["slug"]),
            a["date"], _esc(a["description"])
        )
        for a in articles
    )
    rss_xml = """<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0">
<channel>
  <title>BrokerLens Market News, Blogs &amp; Research</title>
  <link>%s/news/</link>
  <description>Automated, real-time Indian stock market updates, educational blogs, IPO bidding bulletins, and broker analytics.</description>
  <language>en-in</language>
  %s
</channel>
</rss>""" % (site_url, items_xml)
    _write_text(os.path.join(ROOT, "site", "feed.xml"), rss_xml)

    # 5. Write Google News Sitemap (`site/sitemaps/sitemap-news.xml`)
    sitemaps_dir = os.path.join(ROOT, "site", "sitemaps")
    os.makedirs(sitemaps_dir, exist_ok=True)
    news_urls = []
    for a in articles:
        slug = a.get("slug")
        if not slug:
            continue
        art_title = _esc(a.get("title") or "")
        art_date = a.get("date") or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
        news_urls.append(
            f"<url><loc>{site_url}/news/{slug}/</loc><lastmod>{art_date}</lastmod>"
            "<news:news>"
            "<news:publication><news:name>BrokerLens</news:name><news:language>en</news:language></news:publication>"
            f"<news:publication_date>{art_date}</news:publication_date>"
            f"<news:title>{art_title}</news:title>"
            "</news:news>"
            "</url>"
        )
    news_sitemap_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
        'xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">\n'
        + "".join(news_urls)
        + "\n</urlset>"
    )
    _write_text(os.path.join(sitemaps_dir, "sitemap-news.xml"), news_sitemap_xml)

    return written_count, articles


def run_live_generation(site_url="https://www.brokerlens.in"):
    """Fetches live exchange data on the fly and updates news, blogs, and feeds."""
    ingest_path = os.path.join(ROOT, "data", "_ingest.json")
    ingest_data = {}
    if os.path.exists(ingest_path):
        try:
            with open(ingest_path, "r", encoding="utf-8") as f:
                ingest_data = json.load(f)
        except Exception as e:
            print("[news_engine] Warning: Could not read _ingest.json: %s" % e)

    # Attempt live pull from NSE if network allows
    try:
        from .common import Fetcher
        fetcher = Fetcher("nse", referer="https://www.nseindia.com/market-data/live-equity-market",
                          warm_urls=["https://www.nseindia.com/"])
        print("[news_engine] Fetching live market indices from NSE...")
        res = fetcher.get_json("https://www.nseindia.com/api/allIndices")
        if res and isinstance(res, dict) and "data" in res:
            idx_list = []
            for item in res.get("data", []):
                idx_list.append({
                    "symbol": item.get("indexSymbol") or item.get("index"),
                    "last": item.get("last"),
                    "change": item.get("change"),
                    "change_pct": item.get("pChange") or item.get("percentChange"),
                })
            if "nse" not in ingest_data:
                ingest_data["nse"] = {}
            if "pulse" not in ingest_data["nse"]:
                ingest_data["nse"]["pulse"] = {}
            ingest_data["nse"]["pulse"]["indices"] = idx_list
            print("[news_engine] Successfully refreshed %d NSE index quotes." % len(idx_list))

        print("[news_engine] Fetching live IPO subscription disclosures...")
        ipo_res = fetcher.get_json("https://www.nseindia.com/api/ipo-current-issue")
        if ipo_res and isinstance(ipo_res, list):
            current_list = []
            for item in ipo_res:
                sub_val = None
                try:
                    raw_sub = item.get("noOfTimes") or item.get("timesSubscribed")
                    if raw_sub is not None:
                        sub_val = float(raw_sub)
                except Exception:
                    pass
                current_list.append({
                    "symbol": item.get("symbol"),
                    "company": item.get("companyName"),
                    "price_band": item.get("priceBand") or item.get("issuePrice"),
                    "bidding_start": item.get("issueStartDate"),
                    "bidding_end": item.get("issueEndDate"),
                    "times_subscribed": sub_val,
                })
            if "nse" not in ingest_data:
                ingest_data["nse"] = {}
            if "ipo" not in ingest_data["nse"]:
                ingest_data["nse"]["ipo"] = {}
            ingest_data["nse"]["ipo"]["current"] = current_list
            print("[news_engine] Successfully refreshed %d active IPO records." % len(current_list))

        # Save refreshed ingest data
        with open(ingest_path, "w", encoding="utf-8") as f:
            json.dump(ingest_data, f, ensure_ascii=False, indent=2)
    except Exception as ex:
        print("[news_engine] Live fetch skipped or encountered: %s" % ex)

    count, _articles = write_news_suite(ingest_data, site_url)
    print("[news_engine] Successfully published %d news articles, blogs, and research guides." % count)
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Real-Time Automated News, Blogs & Articles Generator")
    parser.add_argument("--live", action="store_true", help="Fetch live quotes and IPO subscription data from NSE")
    parser.add_argument("--site-url", default=os.getenv("SITE_URL", "https://www.brokerlens.in"), help="Site URL for canonicals")
    args = parser.parse_args()

    if args.live:
        run_live_generation(args.site_url)
    else:
        ingest_path = os.path.join(ROOT, "data", "_ingest.json")
        ingest_data = {}
        if os.path.exists(ingest_path):
            with open(ingest_path, "r", encoding="utf-8") as f:
                ingest_data = json.load(f)
        count, _articles = write_news_suite(ingest_data, args.site_url)
        print("[news_engine] Compiled %d news articles, blogs & guides." % count)
