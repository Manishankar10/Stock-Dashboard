# ADR-0005: Multi-Source Market Data Fallbacks and SHA256-Cached Gemini AI Prompts

- **Status**: Accepted
- **Scope**: `modules/common/market_fetcher.py`, `modules/common/nse_charting.py`, `modules/common/ai_prompt_manager.py`, `modules/fundamentals/`, `modules/fundamentals_concalls/`, `modules/official_feeds/`, `modules/broker_research/`, `modules/ipo_tracker/`, `modules/news/`

## Context
Indian financial market data comes from heterogeneous public/exchange portals (Yahoo Finance, NSE, BSE, Screener.in, AMFI, Trendlyne, InvestorGain, IPOWatch, IPOJi, Tickertape) that periodically throttle, change markup, or rate-limit requests. Meanwhile, calling Google Gemini LLMs on large concall PDFs, audio files, or broker reports on every page view would be slow and expensive.

## Decision
- **Resilient Cascading Fetchers + TTL Caches**: Pair primary sources with explicit fallbacks (e.g., NSE direct charting -> Yahoo Finance; Screener.in -> Yahoo `quoteSummary`; 3-source fuzzy-matched IPO consensus; cascading News across Alpha Vantage -> Finnhub -> NewsAPI -> Google News RSS) plus stale-cache fallbacks and outbound call instrumentation (`external_api_logger.py`).
- **Centralized Gemini Prompt Manager & Content Hashing**: Manage customizable prompt templates (`feeds`, `concalls`, `annual_reports`, `ppt`, `broker_research`) in `ai_prompt_manager.py` with fallback model rotation (`gemini-3-flash-preview`, `gemini-flash-lite-latest`, `gemini-3.1-flash-lite-preview`, `gemini-flash-latest`), Gemini Files API routing for attachments `> 20 MB`, SSRF domain whitelisting on official filings, and 6h–24h SHA256-keyed response caching.

## Consequences
- **Positive**: High uptime even when an upstream site rate-limits; deterministic cost control on Gemini API calls; admins can inspect, test, and refine AI prompts without code redeploys.
- **Trade-off**: Upstream HTML/API changes require periodic scraper maintenance, monitored via `/admin` -> External API Call Logs.
