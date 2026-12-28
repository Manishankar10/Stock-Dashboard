"""Fetch recent company announcements from official NSE and BSE endpoints."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
from threading import Lock
import re
import time
from urllib.parse import urljoin

import requests
from requests.adapters import HTTPAdapter


NSE_HOME = "https://www.nseindia.com/"
NSE_API = "https://www.nseindia.com/api/corporate-announcements"
BSE_API = "https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w"
BSE_SCRIP_LIST_API = "https://api.bseindia.com/BseIndiaAPI/api/ListofScripData/w"
BSE_ATTACHMENTS = "https://www.bseindia.com/xml-data/corpfiling/AttachLive/"
NSE_ANNOUNCEMENTS = "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol={symbol}&tabIndex=equity"
BSE_ANNOUNCEMENTS = "https://www.bseindia.com/stock-share-price/"
PAGE_SIZE = 20
FEED_DAYS = 90
CACHE_SECONDS = 300
BSE_MAP_CACHE_SECONDS = 86400
NSE_COOKIE_TTL = 600
BSE_FAIL_COOLDOWN = 1800
MAX_WORKERS = 12
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
}


def _clean_symbol(symbol):
    """Remove Yahoo exchange suffixes before sending symbols to exchange sites."""
    return re.sub(r"\.(?:NS|BO)$", "", str(symbol or "").strip(), flags=re.IGNORECASE).upper()


def _as_iso_date(raw):
    if not raw:
        return ""
    value = str(raw).strip()
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%b-%Y %H:%M", "%d-%b-%Y", "%d-%m-%Y %H:%M:%S", "%d-%m-%Y", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(value, fmt).isoformat(timespec="minutes")
        except ValueError:
            continue
    return value


NOISE_PATTERNS = [
    re.compile(r"loss of share certificate", re.IGNORECASE),
    re.compile(r"duplicate share certificate", re.IGNORECASE),
    re.compile(r"issue of duplicate", re.IGNORECASE),
    re.compile(r"regulation 74\s*\(\s*5\s*\)", re.IGNORECASE),
    re.compile(r"regulation 39\s*\(\s*3\s*\)", re.IGNORECASE),
    re.compile(r"newspaper publication", re.IGNORECASE),
    re.compile(r"newspaper clipping", re.IGNORECASE),
    re.compile(r"copy of newspaper", re.IGNORECASE),
    re.compile(r"copy of advertisement", re.IGNORECASE),
    re.compile(r"e-voting advertisement", re.IGNORECASE),
    re.compile(r"demat.*remat", re.IGNORECASE),
    re.compile(r"confirmation certificate under", re.IGNORECASE),
]

TRADING_WINDOW_NOISE_RE = re.compile(r"closure of trading window|trading window closure|trading window\b", re.IGNORECASE)
NON_NOISE_OVERRIDE_RE = re.compile(
    r"board meeting intimation|outcome of board meeting|financial result|unaudited|audited|"
    r"press release|media release|postal ballot|acquisition|demerger|scheme of arrangement|"
    r"order|allotment|qip|dividend|bonus|split|buyback|credit rating|concall|investor presentation",
    re.IGNORECASE,
)


def is_noise_announcement(subject, details):
    """Filter out routine non-market-moving paperwork excluded from Screener.in /dash/."""
    sub = str(subject or "").strip()
    det = str(details or "").strip()
    text = f"{sub} {det}".lower()
    if any(p.search(text) for p in NOISE_PATTERNS):
        return True
    # Only drop trading window notices when the filing itself is purely about trading window closure
    if TRADING_WINDOW_NOISE_RE.search(sub):
        return True
    if TRADING_WINDOW_NOISE_RE.search(det) and not NON_NOISE_OVERRIDE_RE.search(f"{sub} {det}"):
        return True
    return False


def classify_announcement(subject, details, company=""):
    """Classify exchange announcements into Screener.in /dash/-aligned categories & subcategories."""
    raw_sub = (subject or "").strip()
    raw_det = (details or "").strip()
    text = f"{raw_sub} {raw_det}".lower()

    # Check Exchange Clarification / Rumour Verification FIRST so news headlines mentioning
    # "acquisition" / "merger" / etc. aren't misclassified as M&A or other corporate events.
    if any(k in text for k in ["rumour verification", "rumor verification", "regulation 30(11)", "reg. 30(11)", "sought clarification", "clarification sought", "clarification with respect to news", "clarification on the news", "clarification on news"]):
        category = "Legal & Regulatory"
        subcategory = "Rumour Verification & Clarifications"
    elif any(k in text for k in ["financial result", "financial statement", "un-audited financial", "unaudited financial", "audited financial", "quarterly result", "half year", "financial results for"]):
        category = "Results & Financials"
        subcategory = "Financial Results"
    elif any(k in text for k in ["investor presentation", "earnings presentation", "analyst presentation", "investor deck", "corporate presentation"]):
        category = "Results & Financials"
        subcategory = "Investor Presentation"
    elif any(k in text for k in ["transcript", "audio recording", "recording of concall", "recording of call", "concall recording"]) and any(k in text for k in ["call", "meet", "concall", "analyst"]):
        category = "Results & Financials"
        subcategory = "Concall Transcript & Audio"
    elif any(k in text for k in ["concall", "conference call", "analyst meet", "analyst(s) meet", "analyst / investor meet", "analysts/institutional investor meet", "analyst(s)/investor(s)", "institutional investor meet", "institutional investor(s)", "investor meet", "investors meet", "investor(s) meet", "one-to-one meeting", "schedule of meet", "schedule of analyst"]):
        category = "Results & Financials"
        subcategory = "Concalls & Analyst Meets"
    elif any(k in text for k in ["esop", "esps", "esos", "esis", "employee stock option"]):
        category = "Corporate Actions"
        subcategory = "ESOP / ESPS Allotment"
    elif any(k in text for k in ["qualified institutional placement", "qip", "non-convertible debenture", "ncd", "ccd", "allotment", "preferential issue", "private placement"]):
        category = "Corporate Actions"
        subcategory = "Capital Raising & Allotment"
    elif "dividend" in text:
        category = "Corporate Actions"
        subcategory = "Dividends"
    elif any(k in text for k in ["bonus issue", "bonus shares"]):
        category = "Corporate Actions"
        subcategory = "Bonus Issue"
    elif any(k in text for k in ["sub-division", "stock split", "face value"]):
        category = "Corporate Actions"
        subcategory = "Stock Split"
    elif any(k in text for k in ["buyback", "buy-back", "buy back"]):
        category = "Corporate Actions"
        subcategory = "Buyback of Shares"
    elif any(k in text for k in ["rights issue", "warrants"]):
        category = "Corporate Actions"
        subcategory = "Rights Issue / Warrants"
    elif any(k in text for k in ["usfda", "fda inspection", "form 483", "e-inspection", "regulatory inspection", "who-gmp", "ema inspection", "action(s) taken", "orders passed", "cgst", "gst demand", "gst order", "excise demand", "cestat", "demand order", "show cause", "penalty", "tax demand", "income tax", "itat", "cit(a)", "litigation", "pendency of litigation", "dispute(s)", "court order", "nclt", "tribunal", "sebi order", "fine imposed", "ransomware", "cyberattack", "cyber security", "cyber incident"]):
        category = "Legal & Regulatory"
        subcategory = "Tax / GST & Legal Orders"
    elif any(k in text for k in ["corporate guarantee", "issuance of guarantee", "giving guarantee"]):
        category = "Business & Operations"
        subcategory = "Corporate Guarantee"
    elif any(k in text for k in ["closure of", "strike off", "strike-off", "incorporation of", "dissolution of"]) and "subsidiary" in text:
        category = "Business & Operations"
        subcategory = "Subsidiary Updates"
    elif any(k in text for k in ["demerger", "scheme of arrangement", "acquisition", "acquires", "acquire", "merger", "amalgamation", "joint venture", "stake purchase", "slump sale", "takeover", "divestment", "disinvestment", "diversification"]):
        category = "Business & Operations"
        subcategory = "Acquisitions & Mergers (M&A)"
    elif any(k in text for k in ["bagging/receiving", "orders/contracts", "order(s) or contract(s)", "order win", "bagged order", "award_of_order", "receipt_of_order", "receipt of order", "awarded", "work order", "contract win", "letter of award", "letter of intent", "order intake", "framework agreement", "become l1", "became l1", "l1 bidder"]):
        category = "Business & Operations"
        subcategory = "Orders & Contracts"
    elif any(k in text for k in ["capacity expansion", "capacity addition", "commissioning", "commercial production", "commercial operation", "new plant", "manufacturing facility", "commencement of commercial", "new line(s) of business", "adoption of new line", "branch office", "inauguration of", "inaguration of", "showroom"]):
        category = "Business & Operations"
        subcategory = "Capacity Expansion & Capex"
    elif any(k in text for k in ["esg rating", "esg score", "sustainalytics"]):
        category = "Disclosures"
        subcategory = "ESG Ratings"
    elif any(k in text for k in ["credit rating", "rating assigned", "rating reaffirmed", "rating upgraded", "rating downgraded", "issuer rating", "crisil", "icra", "care rating", "fitch", "ind-ra", "india ratings", "brickwork", "moody", "s&p"]):
        category = "Credit Ratings"
        subcategory = "Credit Ratings"
    elif any(k in text for k in ["reg. 29(2)", "regulation 29(2)", "reg. 29(1)", "regulation 29(1)", "sast"]):
        if any(p in text for p in ["reg. 31(1)", "reg. 31(2)", "regulation 31", "pledge"]):
            category = "Insider & Shareholding"
            subcategory = "Shareholding Pattern"
        else:
            category = "Insider & Shareholding"
            subcategory = "SAST Disclosures"
    elif any(k in text for k in ["insider trading", "regulation 7(2)", "reg. 7(2)", "prohibition of insider"]):
        category = "Insider & Shareholding"
        subcategory = "Insider Trades"
    elif any(k in text for k in ["shareholding pattern", "promoter pledge", "reg. 31(1)", "reg. 31(2)", "regulation 31"]):
        category = "Insider & Shareholding"
        subcategory = "Shareholding Pattern"
    elif any(k in text for k in ["postal ballot", "scrutinizer", "shareholder meeting", "shareholders meeting", "annual general meeting", "extra-ordinary general meeting", "extraordinary general meeting", "agm", "egm", "notice of meeting", "record date for the purpose of meeting", "book closure"]):
        category = "Board & Shareholder Meetings"
        subcategory = "Shareholder Meeting / Postal Ballot"
    elif "outcome of board meeting" in text:
        category = "Board & Shareholder Meetings"
        subcategory = "Outcome of Board Meeting"
    elif "board meeting" in text:
        category = "Board & Shareholder Meetings"
        subcategory = "Board Meeting Intimation"
    elif any(k in text for k in ["change in management", "change in directorate", "resignation", "appointment", "cessation", "superannuation", "demise", "sad demise", "chief executive", "ceo", "cfo", "managing director", "whole-time director", "independent director", "remuneration", "company secretary", "compliance officer", "statutory auditor"]):
        category = "Management & Governance"
        subcategory = "Management & KMP Changes"
    elif any(k in text for k in ["press release", "media release", "interaction with media", "business update", "operational update", "product launch"]):
        category = "Business & Operations"
        subcategory = "Press Release & Updates"
    elif re.search(r"(?<!semi-)(?<!semi\s)\bannual report\b|\bbrsr\b|\bintegrated report\b", text):
        category = "Disclosures"
        subcategory = "Annual Report"
    elif any(k in text for k in ["semi-annual report", "semi annual report", "trading approval", "registrar and share transfer agent", "amendments to memorandum", "articles of association", "moa", "aoa"]):
        category = "Disclosures"
        subcategory = "Regulatory Disclosures"
    elif any(k in text for k in ["regulation 30", "sebi (lodr)", "sebi (pit)", "change in control", "sebi approves"]):
        category = "Disclosures"
        subcategory = "Regulatory Disclosures"
    else:
        category = "Company Update"
        subcategory = "General Updates"

    # Extract clean headline: Remove generic boilerplate
    clean_title = raw_det or raw_sub
    clean_title = re.sub(r"^.*?\bhas informed the Exchange\s+(?:about|regarding)\s*", "", clean_title, flags=re.IGNORECASE)
    clean_title = clean_title.strip().strip("'\"")
    if not clean_title or len(clean_title) < 5 or clean_title.lower() in ["general updates", "updates"]:
        clean_title = raw_sub

    return category, subcategory, clean_title


class OfficialFeedsProvider:
    def __init__(self):
        self._cache = {}
        self._lock = Lock()
        self._bse_map_lock = Lock()
        self._bse_scrip_map = None
        self._bse_scrip_map_time = 0
        self._bse_blocked_until = 0
        self._bse_checked = False
        self._bse_probe_lock = Lock()
        self._nse_session_lock = Lock()
        self._nse_session = None
        self._nse_cookie_time = 0
        self._db_feeds_cache = None
        self._db_feeds_cache_time = 0
        self._db_feeds_lock = Lock()

    def _get_screener_db_feed_items(self, symbol_set, refresh=False):
        """Load Insider Trades & Shareholding Pattern updates from DB (cached 5m) for all stocks."""
        now = time.time()
        with self._db_feeds_lock:
            if not refresh and self._db_feeds_cache is not None and now - self._db_feeds_cache_time < CACHE_SECONDS:
                cached_insider, cached_shp = self._db_feeds_cache
            else:
                cached_insider, cached_shp = [], []
                try:
                    import db_store
                    if db_store.db is not None:
                        tx_doc = db_store.db["transactions_deals"].find_one({}, {"deals": 1})
                        if tx_doc and isinstance(tx_doc.get("deals"), list):
                            cached_insider = [d for d in tx_doc["deals"] if d.get("deal_type") == "insider"]
                        sh_doc = db_store.db["shareholding_patterns"].find_one({}, {"records": 1})
                        if sh_doc and isinstance(sh_doc.get("records"), list):
                            cached_shp = sh_doc["records"]
                except Exception:
                    pass
                self._db_feeds_cache = (cached_insider, cached_shp)
                self._db_feeds_cache_time = now

        cutoff = (date.today() - timedelta(days=FEED_DAYS)).isoformat()
        items = []

        # 1. Insider Trades (matching Screener.in /dash/ "Insider Trades")
        for d in cached_insider:
            sym = _clean_symbol(d.get("symbol"))
            if not sym or sym not in symbol_set:
                continue
            dt_str = str(d.get("date") or "").strip()
            if not dt_str or dt_str < cutoff:
                continue
            time_part = str(d.get("time_display") or "00:00").strip()[:5]
            iso_dt = f"{dt_str}T{time_part}" if re.match(r"^\d{2}:\d{2}$", time_part) else f"{dt_str}T00:00"
            action = str(d.get("action") or "").upper()
            verb = "Acquisition" if action in ("BUY", "ACQUISITION") else ("Disposal" if action in ("SELL", "DISPOSAL") else action.title() or "Trade")
            qty = d.get("quantity")
            try:
                qty_fmt = f"{int(round(float(qty))):,}" if qty not in (None, "") else ""
            except (TypeError, ValueError):
                qty_fmt = str(qty or "")
            val_fmt = str(d.get("value_formatted") or "").strip()
            person_cat = str(d.get("person_category") or "").strip()
            client_name = str(d.get("client_name") or "").strip()
            mode = str(d.get("mode") or "").strip()
            headline = f"{verb} of {qty_fmt} equity".strip() + (f" worth {val_fmt}" if val_fmt else "") + (f" by {person_cat.lower()}" if person_cat else "")
            details_parts = [p for p in (client_name, mode, d.get("source")) if p]
            items.append({
                "symbol": sym,
                "company": d.get("company") or sym,
                "subject": headline,
                "category": "Insider & Shareholding",
                "subcategory": "Insider Trades",
                "details": " · ".join(details_parts),
                "date": iso_dt,
                "source": "Insider Trade",
                "url": d.get("filing_url") or "",
                "source_page": "",
                "id": str(d.get("id") or f"IT-{sym}-{dt_str}-{client_name}-{qty}"),
            })

        # 2. Shareholding Pattern Updates (matching Screener.in /dash/ "Shareholding Pattern")
        for r in cached_shp:
            sym = _clean_symbol(r.get("symbol"))
            if not sym or sym not in symbol_set:
                continue
            raw_bcast = str(r.get("broadcastDate") or r.get("submissionDate") or r.get("date") or "").strip()
            iso_dt = _as_iso_date(raw_bcast)
            if not iso_dt or iso_dt[:10] < cutoff:
                continue
            raw_period = str(r.get("date") or "").strip()
            try:
                period_lbl = datetime.strptime(raw_period, "%d-%b-%Y").strftime("%b %Y")
            except ValueError:
                period_lbl = raw_period
            def _fmt_leg(label, val, chg):
                if val is None:
                    return None
                if chg is not None and chg != 0:
                    return f"{label} {float(val):.2f}% ({float(chg):+.2f}%)"
                return f"{label} {float(val):.2f}%"
            legs = [
                _fmt_leg("Promoter", r.get("promoter_pct"), r.get("change_promoter_pct")),
                _fmt_leg("FII", r.get("fii_pct"), r.get("change_fii_pct")),
                _fmt_leg("DII", r.get("dii_pct"), r.get("change_dii_pct")),
                _fmt_leg("Public", r.get("public_pct"), r.get("change_public_pct")),
            ]
            summary_line = " · ".join([x for x in legs if x])
            items.append({
                "symbol": sym,
                "company": r.get("name") or sym,
                "subject": f"Shareholding Pattern - {period_lbl}" if period_lbl else "Shareholding Pattern Update",
                "category": "Insider & Shareholding",
                "subcategory": "Shareholding Pattern",
                "details": summary_line,
                "date": iso_dt,
                "source": "Shareholding",
                "url": r.get("xbrl") or "",
                "source_page": "",
                "id": f"SHP-{sym}-{r.get('recordId') or raw_period}",
            })

        return items

    def _get_cached_symbol_feed(self, symbol, page=1, refresh=False):
        key = _clean_symbol(symbol)
        now = time.time()
        cache_key = (key, max(1, int(page)))
        with self._lock:
            cached = self._cache.get(cache_key)
            if not refresh and cached and now - cached[0] < CACHE_SECONDS:
                return cached[1]

        records = self._fetch_symbol(key, page)
        with self._lock:
            previous = self._cache.get((key, max(1, int(page)) - 1)) if int(page) > 1 else None
            if previous and {record.get("id") for record in records[0]} == {record.get("id") for record in previous[1][0]}:
                # Some exchange endpoints ignore page parameters. Stop safely
                # if the next request simply repeats the preceding batch.
                records = ([], False)
            self._cache[cache_key] = (now, records)
        return records

    def _get_nse_session(self, force_refresh=False):
        """Return a shared, pooled NSE session with cached cookies."""
        now = time.time()
        if not force_refresh and self._nse_session is not None and now - self._nse_cookie_time < NSE_COOKIE_TTL:
            return self._nse_session
        with self._nse_session_lock:
            now = time.time()
            if not force_refresh and self._nse_session is not None and now - self._nse_cookie_time < NSE_COOKIE_TTL:
                return self._nse_session
            session = self._nse_session
            if session is None:
                session = requests.Session()
                adapter = HTTPAdapter(pool_connections=16, pool_maxsize=16)
                session.mount("https://", adapter)
                session.mount("http://", adapter)
                self._nse_session = session
            try:
                session.get(NSE_HOME, headers=HEADERS, timeout=8)
                self._nse_cookie_time = time.time()
            except requests.RequestException:
                # Short cooldown before retrying a failed homepage prime
                self._nse_cookie_time = time.time() - (NSE_COOKIE_TTL - 15)
            return session

    def _is_bse_blocked(self):
        return time.time() < self._bse_blocked_until

    def _trip_bse_breaker(self):
        self._bse_blocked_until = time.time() + BSE_FAIL_COOLDOWN
        self._bse_checked = False

    def _fetch_symbol(self, symbol, page=1):
        if not symbol or symbol.startswith("^") or "=F" in symbol:
            return [], False

        nse_records, nse_has_more = self._fetch_nse(symbol, page)
        if self._is_bse_blocked():
            return nse_records, nse_has_more

        bse_records = []
        bse_has_more = False
        if self._bse_checked:
            bse_code = self._resolve_bse_scrip_code(symbol)
            if bse_code and not self._is_bse_blocked():
                bse_records, bse_has_more = self._fetch_bse(bse_code, page, symbol)
        elif self._bse_probe_lock.acquire(blocking=False):
            # Only one thread probes BSE on cold start so parallel NSE fetches stay fast.
            try:
                if not self._is_bse_blocked() and not self._bse_checked:
                    bse_code = self._resolve_bse_scrip_code(symbol)
                    if bse_code and not self._is_bse_blocked():
                        bse_records, bse_has_more = self._fetch_bse(bse_code, page, symbol)
                        if not self._is_bse_blocked():
                            self._bse_checked = True
            finally:
                self._bse_probe_lock.release()

        if not bse_records:
            return nse_records, nse_has_more
        return nse_records + bse_records, nse_has_more or bse_has_more

    def _resolve_bse_scrip_code(self, symbol):
        if self._is_bse_blocked():
            return None
        if symbol.isdigit():
            return symbol
        now = time.time()
        with self._bse_map_lock:
            if self._is_bse_blocked():
                return None
            with self._lock:
                if self._bse_scrip_map is not None and now - self._bse_scrip_map_time < BSE_MAP_CACHE_SECONDS:
                    return self._bse_scrip_map.get(symbol)
            mapping = self._fetch_bse_scrip_map()
            if mapping is None:
                self._trip_bse_breaker()
                return None
            with self._lock:
                self._bse_scrip_map = mapping
                self._bse_scrip_map_time = now
            return mapping.get(symbol)

    def _fetch_bse_scrip_map(self):
        headers = dict(HEADERS)
        headers["Origin"] = "https://www.bseindia.com"
        headers["Referer"] = "https://www.bseindia.com/"
        try:
            response = requests.get(
                BSE_SCRIP_LIST_API,
                params={"segment": "Equity", "status": "Active"},
                headers=headers,
                timeout=20,
            )
            response.raise_for_status()
            payload = response.json()
        except (requests.RequestException, ValueError):
            return None

        rows = payload if isinstance(payload, list) else []
        if isinstance(payload, dict):
            rows = payload.get("Table", payload.get("data", payload.get("Data", [])))
        mapping = {}
        for row in rows if isinstance(rows, list) else []:
            ticker = str(row.get("scrip_id") or row.get("SCRIP_ID") or row.get("SCRIP_ID_CD") or row.get("symbol") or "").strip().upper()
            code = str(row.get("SCRIP_CD") or row.get("scripcode") or row.get("scrip_code") or "").strip()
            if ticker and code.isdigit():
                mapping[ticker] = code
        return mapping

    def _fetch_nse(self, symbol, page=1):
        today = date.today()
        params = {
            "index": "equities",
            "symbol": symbol,
            "from_date": (today - timedelta(days=FEED_DAYS)).strftime("%d-%m-%Y"),
            "to_date": today.strftime("%d-%m-%Y"),
            "page": max(1, int(page)),
            "limit": PAGE_SIZE,
            "size": PAGE_SIZE,
        }
        headers = dict(HEADERS)
        headers["Referer"] = "https://www.nseindia.com/companies-listing/corporate-filings-announcements"
        payload = None
        for attempt in range(2):
            session = self._get_nse_session(force_refresh=(attempt == 1))
            try:
                response = session.get(NSE_API, params=params, headers=headers, timeout=12)
                if response.status_code in (401, 403) and attempt == 0:
                    continue
                response.raise_for_status()
                payload = response.json()
                break
            except (requests.RequestException, ValueError):
                return [], False
        if payload is None:
            return [], False

        if isinstance(payload, dict):
            payload = payload.get("data", payload.get("records", []))
        if not isinstance(payload, list):
            return [], False

        has_more = len(payload) >= PAGE_SIZE
        output = []
        for item in payload[:PAGE_SIZE]:
            subject = str(item.get("desc") or item.get("subject") or item.get("SUBJECT") or "").strip()
            details = str(item.get("attchmntText") or item.get("details") or "").strip()
            if not subject and not details:
                continue

            company_name = item.get("sm_name") or item.get("companyName") or item.get("company") or symbol
            if is_noise_announcement(subject, details):
                continue

            category, subcategory, clean_headline = classify_announcement(subject, details, company_name)
            attachment = item.get("attchmntFile") or item.get("attachment") or item.get("ATTACHMENT") or ""
            output.append({
                "symbol": _clean_symbol(item.get("symbol") or symbol),
                "company": company_name,
                "subject": clean_headline,
                "category": category,
                "subcategory": subcategory,
                "details": details,
                "date": _as_iso_date(item.get("an_dt") or item.get("broadcastDateTime") or item.get("date")),
                "source": "NSE",
                "url": urljoin("https://www.nseindia.com/", str(attachment)) if attachment else NSE_ANNOUNCEMENTS.format(symbol=symbol),
                "source_page": NSE_ANNOUNCEMENTS.format(symbol=symbol),
                "id": str(item.get("seq_id") or item.get("id") or f"NSE-{symbol}-{subject}-{item.get('an_dt', '')}"),
            })
        return output, has_more

    def _fetch_bse(self, scrip_code, page=1, watchlist_symbol=None):
        today = date.today()
        params = {
            "pageno": max(1, int(page)),
            "pagesize": PAGE_SIZE,
            "pageSize": PAGE_SIZE,
            "strCat": -1,
            "subcategory": -1,
            "strPrevDate": (today - timedelta(days=FEED_DAYS)).strftime("%Y%m%d"),
            "strToDate": today.strftime("%Y%m%d"),
            "strSearch": "P",
            "strscrip": scrip_code,
            "strType": "C",
        }
        headers = dict(HEADERS)
        headers["Origin"] = "https://www.bseindia.com"
        headers["Referer"] = "https://www.bseindia.com/"
        try:
            response = requests.get(BSE_API, params=params, headers=headers, timeout=8)
            if response.status_code == 403:
                self._trip_bse_breaker()
                return [], False
            response.raise_for_status()
            payload = response.json()
        except (requests.RequestException, ValueError):
            return [], False

        rows = payload.get("Table", []) if isinstance(payload, dict) else []
        has_more = len(rows) >= PAGE_SIZE
        output = []
        for item in rows[:PAGE_SIZE]:
            subject = str(item.get("SUBCATNAME") or item.get("CATEGORYNAME") or item.get("HEADLINE") or "").strip()
            details = str(item.get("HEADLINE") or item.get("NEWSSUB") or "").strip()
            if not subject and not details:
                continue

            company_name = item.get("SLONGNAME") or item.get("LONG_NAME") or scrip_code
            if is_noise_announcement(subject, details):
                continue

            category, subcategory, clean_headline = classify_announcement(subject, details, company_name)
            attachment = str(item.get("ATTACHMENTNAME") or "").strip()
            output.append({
                "symbol": _clean_symbol(watchlist_symbol or scrip_code),
                "company": company_name,
                "subject": clean_headline,
                "category": category,
                "subcategory": subcategory,
                "details": details,
                "date": _as_iso_date(item.get("DT_TM") or item.get("NEWS_DT") or item.get("NEWS_DT_TM")),
                "source": "BSE",
                "url": urljoin(BSE_ATTACHMENTS, attachment) if attachment else BSE_ANNOUNCEMENTS,
                "source_page": BSE_ANNOUNCEMENTS,
                "id": str(item.get("NEWSID") or item.get("NEWS_ID") or f"BSE-{scrip_code}-{subject}-{item.get('DT_TM', '')}"),
            })
        return output, has_more

    def get_feed(self, symbols, page=1, category="", subcategory="", refresh=False):
        symbol_by_base = {}
        for raw_symbol in symbols or []:
            cleaned = _clean_symbol(raw_symbol)
            if cleaned:
                symbol_by_base.setdefault(cleaned, str(raw_symbol).strip().upper())
        unique_symbols = list(symbol_by_base)
        records = []
        failures = 0
        has_more = False
        with ThreadPoolExecutor(max_workers=min(MAX_WORKERS, max(1, len(unique_symbols)))) as executor:
            futures = {executor.submit(self._get_cached_symbol_feed, symbol, page, refresh): symbol for symbol in unique_symbols}
            for future in as_completed(futures):
                try:
                    symbol_records, symbol_has_more = future.result()
                    records.extend(symbol_records)
                    has_more = has_more or symbol_has_more
                except Exception:
                    failures += 1

        # DB feeds (transactions_deals / shareholding_patterns) disabled for now;
        # Official Feeds serves live NSE/BSE announcements only.

        deduped = {}
        for record in records:
            deduped[record["id"]] = record
        all_records = list(deduped.values())
        for record in all_records:
            record["chart_symbol"] = symbol_by_base.get(_clean_symbol(record.get("symbol")), record.get("symbol", ""))
        all_records.sort(key=lambda item: item.get("date", ""), reverse=True)
        categories = sorted({item["category"] for item in all_records if item.get("category")}, key=str.casefold)
        sub_pool = [item for item in all_records if not category or item.get("category") == category]
        subcategories = sorted({item["subcategory"] for item in sub_pool if item.get("subcategory")}, key=str.casefold)
        selected = [
            item for item in all_records
            if (not category or item.get("category") == category)
            and (not subcategory or item.get("subcategory") == subcategory)
        ]
        return {
            "items": selected[:PAGE_SIZE],
            "page": max(1, page),
            "page_size": PAGE_SIZE,
            "has_more": has_more,
            "total": None,
            "categories": categories,
            "subcategories": subcategories,
            "symbols_count": len(unique_symbols),
            "failed_symbols": failures,
            "category": category or "All",
            "period_days": FEED_DAYS,
        }
