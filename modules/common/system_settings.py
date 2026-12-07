import os
import json
import time
import threading
from modules.common.data_paths import SYSTEM_SETTINGS_FILE
from db_store import load_system_settings_db, save_system_settings_db

VALID_MARKET_DATA_SOURCES = ("yahoo", "nse", "nse_charts")

DEFAULT_SYSTEM_SETTINGS = {
    "max_watchlists_per_user": 10,
    "max_stocks_per_watchlist": 50,
    "watchlist_refresh_interval_sec": 30,
    "portfolio_refresh_interval_sec": 30,
    "chart_refresh_interval_sec": 10,
    "market_data_source": "yahoo",
    "research_document_websites": "trendlyne.com, screener.in, bseindia.com, hdfcsec.com, sbisecurities.in, icicidirect.com",
    "ai_prompts": {},
    "fcm_vapid_public_key": "",
    "fcm_vapid_private_key": "",
    "fcm_project_id": "",
    "fcm_messaging_sender_id": "",
    "fcm_api_key": "",
    "fcm_app_id": ""
}

_SETTINGS_LOCK = threading.RLock()
_SYSTEM_SETTINGS_CACHE = None
_SYSTEM_SETTINGS_CACHE_TIME = 0
_SYSTEM_SETTINGS_CACHE_TTL = 30  # Fallback TTL when running across distributed containers
_LAST_SETTINGS_MTIME_NS = 0
_LAST_MTIME_CHECK_TS = 0
_HOT_MARKET_DATA_SOURCE = None


def _normalize_market_data_source(val):
    s = str(val or "yahoo").strip().lower()
    return s if s in VALID_MARKET_DATA_SOURCES else "yahoo"


def _get_settings_file_mtime_ns():
    try:
        return os.stat(SYSTEM_SETTINGS_FILE).st_mtime_ns
    except OSError:
        return 0


def _clear_data_caches_on_source_change():
    """Clear live quote and OHLCV chart caches when Admin switches data provider."""
    try:
        from modules.common.market_fetcher import stock_cache
        stock_cache.clear()
    except Exception:
        pass
    try:
        from modules.common.nse_charting import clear_nse_chart_caches
        clear_nse_chart_caches()
    except Exception:
        pass


def get_system_settings(force_refresh=False):
    global _SYSTEM_SETTINGS_CACHE, _SYSTEM_SETTINGS_CACHE_TIME, _LAST_SETTINGS_MTIME_NS, _LAST_MTIME_CHECK_TS, _HOT_MARKET_DATA_SOURCE
    now = time.time()
    with _SETTINGS_LOCK:
        cur_mtime = _get_settings_file_mtime_ns()
        file_changed = (cur_mtime != 0 and cur_mtime != _LAST_SETTINGS_MTIME_NS)
        if not force_refresh and not file_changed and _SYSTEM_SETTINGS_CACHE is not None and (now - _SYSTEM_SETTINGS_CACHE_TIME) < _SYSTEM_SETTINGS_CACHE_TTL:
            return dict(_SYSTEM_SETTINGS_CACHE)

        settings = load_system_settings_db(SYSTEM_SETTINGS_FILE, lambda: dict(DEFAULT_SYSTEM_SETTINGS))
        settings["market_data_source"] = _normalize_market_data_source(settings.get("market_data_source"))
        _SYSTEM_SETTINGS_CACHE = settings
        _SYSTEM_SETTINGS_CACHE_TIME = now
        _LAST_SETTINGS_MTIME_NS = cur_mtime
        _LAST_MTIME_CHECK_TS = now
        _HOT_MARKET_DATA_SOURCE = settings["market_data_source"]
        return dict(settings)


def get_market_data_source():
    """Ultra-fast hot RAM lookup for the active data source (syncs across workers via file mtime)."""
    global _LAST_MTIME_CHECK_TS, _LAST_SETTINGS_MTIME_NS, _HOT_MARKET_DATA_SOURCE
    now = time.time()
    hot = _HOT_MARKET_DATA_SOURCE
    if hot is not None and (now - _LAST_MTIME_CHECK_TS) < 1.5:
        return hot

    with _SETTINGS_LOCK:
        _LAST_MTIME_CHECK_TS = now
        cur_mtime = _get_settings_file_mtime_ns()
        file_changed = (cur_mtime != 0 and cur_mtime != _LAST_SETTINGS_MTIME_NS)
        if _HOT_MARKET_DATA_SOURCE is not None and not file_changed and (now - _SYSTEM_SETTINGS_CACHE_TIME) < _SYSTEM_SETTINGS_CACHE_TTL:
            return _HOT_MARKET_DATA_SOURCE
        settings = get_system_settings(force_refresh=file_changed)
        return settings.get("market_data_source", "yahoo")


def invalidate_system_settings_cache():
    global _SYSTEM_SETTINGS_CACHE, _SYSTEM_SETTINGS_CACHE_TIME, _HOT_MARKET_DATA_SOURCE, _LAST_SETTINGS_MTIME_NS, _LAST_MTIME_CHECK_TS
    with _SETTINGS_LOCK:
        _SYSTEM_SETTINGS_CACHE = None
        _SYSTEM_SETTINGS_CACHE_TIME = 0
        _HOT_MARKET_DATA_SOURCE = None
        _LAST_SETTINGS_MTIME_NS = 0
        _LAST_MTIME_CHECK_TS = 0


def update_system_settings(new_settings):
    global _SYSTEM_SETTINGS_CACHE, _SYSTEM_SETTINGS_CACHE_TIME, _HOT_MARKET_DATA_SOURCE, _LAST_SETTINGS_MTIME_NS, _LAST_MTIME_CHECK_TS
    with _SETTINGS_LOCK:
        current = get_system_settings(force_refresh=True)
        prev_data_source = _normalize_market_data_source(current.get("market_data_source"))

        # Unwrap nested settings if passed
        if "settings" in new_settings and isinstance(new_settings["settings"], dict):
            new_settings = new_settings["settings"]

        if "max_watchlists_per_user" in new_settings:
            try:
                val = int(new_settings["max_watchlists_per_user"])
                if val < 1:
                    raise ValueError("Total number of watchlists per user must be a positive integer (minimum 1).")
                current["max_watchlists_per_user"] = val
            except (ValueError, TypeError) as e:
                raise ValueError("Total number of watchlists per user must be a positive integer (minimum 1).") from e

        if "watchlist_refresh_interval_sec" in new_settings:
            try:
                val = int(new_settings["watchlist_refresh_interval_sec"])
                if val < 3:
                    raise ValueError("Watchlist refresh interval must be at least 3 seconds.")
                current["watchlist_refresh_interval_sec"] = val
            except (ValueError, TypeError) as e:
                raise ValueError("Watchlist refresh interval must be a positive integer (minimum 3 seconds).") from e

        if "portfolio_refresh_interval_sec" in new_settings:
            try:
                val = int(new_settings["portfolio_refresh_interval_sec"])
                if val < 3:
                    raise ValueError("Portfolio refresh interval must be at least 3 seconds.")
                current["portfolio_refresh_interval_sec"] = val
            except (ValueError, TypeError) as e:
                raise ValueError("Portfolio refresh interval must be a positive integer (minimum 3 seconds).") from e

        if "chart_refresh_interval_sec" in new_settings:
            try:
                val = int(new_settings["chart_refresh_interval_sec"])
                if val < 3:
                    raise ValueError("Chart refresh interval must be at least 3 seconds.")
                current["chart_refresh_interval_sec"] = val
            except (ValueError, TypeError) as e:
                raise ValueError("Chart refresh interval must be a positive integer (minimum 3 seconds).") from e

        if "market_data_source" in new_settings:
            raw_src = str(new_settings["market_data_source"] or "").strip().lower()
            if raw_src not in VALID_MARKET_DATA_SOURCES:
                raise ValueError("Market data source must be 'yahoo', 'nse', or 'nse_charts'.")
            current["market_data_source"] = raw_src

        if "max_stocks_per_watchlist" in new_settings:
            try:
                val = int(new_settings["max_stocks_per_watchlist"])
                if val < 1:
                    raise ValueError("Total number of stocks per watchlist must be a positive integer (minimum 1).")
                current["max_stocks_per_watchlist"] = val
            except (ValueError, TypeError) as e:
                raise ValueError("Total number of stocks per watchlist must be a positive integer (minimum 1).") from e

        if "ai_prompts" in new_settings and isinstance(new_settings["ai_prompts"], dict):
            if "ai_prompts" not in current or not isinstance(current["ai_prompts"], dict):
                current["ai_prompts"] = {}
            for k, v in new_settings["ai_prompts"].items():
                if isinstance(v, str):
                    current["ai_prompts"][k] = v.strip()

        if "fcm_vapid_public_key" in new_settings:
            current["fcm_vapid_public_key"] = str(new_settings["fcm_vapid_public_key"]).strip()
        if "fcm_vapid_private_key" in new_settings:
            current["fcm_vapid_private_key"] = str(new_settings["fcm_vapid_private_key"]).strip()
        if "fcm_project_id" in new_settings:
            current["fcm_project_id"] = str(new_settings["fcm_project_id"]).strip()
        if "fcm_messaging_sender_id" in new_settings:
            current["fcm_messaging_sender_id"] = str(new_settings["fcm_messaging_sender_id"]).strip()
        if "fcm_api_key" in new_settings:
            current["fcm_api_key"] = str(new_settings["fcm_api_key"]).strip()
        if "fcm_app_id" in new_settings:
            current["fcm_app_id"] = str(new_settings["fcm_app_id"]).strip()

        if "research_document_websites" in new_settings:
            raw_val = str(new_settings["research_document_websites"]).strip()
            parts = [p.strip() for p in raw_val.split(",") if p.strip()]
            current["research_document_websites"] = ", ".join(parts) if parts else "trendlyne.com, screener.in, bseindia.com, hdfcsec.com, sbisecurities.in, icicidirect.com"
            try:
                from modules.broker_research.broker_research_provider import clear_broker_research_cache
                clear_broker_research_cache()
            except Exception:
                pass

        # Smart Auto-Correction: If VAPID Key and Web API Key were swapped
        v_val = current.get("fcm_vapid_public_key", "")
        a_val = current.get("fcm_api_key", "")
        if v_val.startswith("AIzaSy") and (a_val.startswith("B") or len(a_val) > 50):
            current["fcm_vapid_public_key"] = a_val
            current["fcm_api_key"] = v_val
        elif v_val.startswith("AIzaSy") and not a_val:
            current["fcm_api_key"] = v_val
            current["fcm_vapid_public_key"] = ""

        # Clean any accidental root keys like 'success' or nested 'settings'
        new_data_source = _normalize_market_data_source(current.get("market_data_source"))
        clean_settings = {
            "max_watchlists_per_user": current.get("max_watchlists_per_user", 10),
            "max_stocks_per_watchlist": current.get("max_stocks_per_watchlist", 50),
            "watchlist_refresh_interval_sec": current.get("watchlist_refresh_interval_sec", 30),
            "portfolio_refresh_interval_sec": current.get("portfolio_refresh_interval_sec", 30),
            "chart_refresh_interval_sec": current.get("chart_refresh_interval_sec", 10),
            "market_data_source": new_data_source,
            "research_document_websites": current.get("research_document_websites", "trendlyne.com, screener.in, bseindia.com, hdfcsec.com, sbisecurities.in, icicidirect.com"),
            "ai_prompts": current.get("ai_prompts", {}),
            "fcm_vapid_public_key": current.get("fcm_vapid_public_key", ""),
            "fcm_vapid_private_key": current.get("fcm_vapid_private_key", ""),
            "fcm_project_id": current.get("fcm_project_id", ""),
            "fcm_messaging_sender_id": current.get("fcm_messaging_sender_id", ""),
            "fcm_api_key": current.get("fcm_api_key", ""),
            "fcm_app_id": current.get("fcm_app_id", "")
        }

        save_system_settings_db(clean_settings, SYSTEM_SETTINGS_FILE)
        _SYSTEM_SETTINGS_CACHE = clean_settings
        _SYSTEM_SETTINGS_CACHE_TIME = time.time()
        _LAST_SETTINGS_MTIME_NS = _get_settings_file_mtime_ns()
        _LAST_MTIME_CHECK_TS = _SYSTEM_SETTINGS_CACHE_TIME
        _HOT_MARKET_DATA_SOURCE = new_data_source
        if new_data_source != prev_data_source:
            _clear_data_caches_on_source_change()
        return dict(clean_settings)
