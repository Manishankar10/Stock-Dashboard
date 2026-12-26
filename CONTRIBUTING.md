# Contributing to Capital Desk

Thank you for contributing to **Capital Desk**. This guide explains how the codebase is structured, how to develop locally without breaking multi-user isolation or persistence guarantees, and what checks to run before opening a pull request.

---

## 1. Local Development Setup

### Prerequisites
- Python 3.8+
- Git

### Environment & Run
```powershell
git clone <your-repository-url>
cd Capital-Desk
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```
Edit `.env` to configure `SECRET_KEY`, optional `GEMINI_API_KEY`, and optional `MONGO_URI` (when `MONGO_URI` is unset, the app automatically falls back to SQLite in `user_data/capital_desk.db` and local JSON files).

Start the server:
```powershell
.\venv\Scripts\python.exe app.py
```
Visit `http://127.0.0.1:5000`. The default `admin` account is seeded automatically if no `users.json` or `users` MongoDB collection exists.

---

## 2. Architecture & Coding Conventions

### Adding a New Feature Module
Capital Desk organizes features as independent **Flask Blueprints** inside `modules/<feature_name>/`:
1. **Backend Blueprint**: Create `modules/<feature_name>/__init__.py` (or `<feature_name>_routes.py`) exposing `<feature_name>_bp` and, if dependencies (`login_required`, `BASE_DATA_DIR`, `fetcher`) are injected at startup, an `init_<feature_name>(...)` function.
2. **Register in `app.py`**:
   - Import the blueprint and call `app.register_blueprint(<feature_name>_bp)`.
   - If the view opens as a top-level SPA tab, add its page route in `app.py` (calling `render_template("index.html", initial_tab="<tab-name>")`) and register the tab in `static/js/core/router.js` (`AppRouter`) and `templates/components/sidebar.html`.
3. **Templates & Static Assets**:
   - Place feature HTML templates under `modules/<feature_name>/` (loaded automatically by `jinja2.ChoiceLoader` configured in `app.py`) and include them in `templates/index.html`.
   - Static JS/CSS files under `modules/<feature>/` are served via `/modules/<path:filename>` (which explicitly blocks `.py`, `.pyc`, `.db`, `.env`, and `.json` files). Bump `?v=` query strings in `templates/index.html` when modifying CSS/JS so browsers and the PWA Service Worker pick up fresh assets.

### Security, Role & Auth Rules
- **Route Protection**: Decorate authenticated endpoints with `@login_required` and administrative endpoints with `@admin_required` from `modules/common/auth_utils.py`. API routes under `/api/*` automatically return JSON `401` / `403` rather than HTML redirects.
- **Role-Aware Terminology**: Never hardcode `"Portfolio"` assumptions where standard non-admin users should see `"Paperfolio"`. On templates, use `{{ portfolio_label }}` / `{{ portfolios_label }}`; dynamically generated frontend text is automatically adapted by `applyPaperfolioText` in `static/js/core/app-core.js`.
- **Never Commit Secrets or User Data**: Ensure `.env`, `users.json`, `user_data/`, `app_data/*.json`, `app_data/*.db`, and backup JSONs remain ignored by `.gitignore`. Only commit sanitized `.example.json` templates or `seed_*.json` datasets.

### Persistence & Timezone Rules
- **Hybrid Storage (`db_store.py`)**: Use `load_user_doc_db` / `save_user_doc_db` for per-user JSON documents (automatically mirrored to MongoDB Atlas + atomic `.tmp` + `os.replace` writes in `user_data/`). Use `db_store` helpers for shared datasets backed by MongoDB + SQLite.
- **Historical Closing Prices**: `stock_closing_prices` runs strictly on MongoDB Atlas (legacy SQLite `stock_closing_prices` tables are intentionally dropped at init). Do not re-introduce SQLite storage for EOD candle histories.
- **IST Timestamps**: Use helpers from `modules/common/ist_datetime.py` (`now_ist`, `format_ist_display`, `is_market_hours`) rather than naive local or UTC server clocks so market hours (`09:15–15:30 IST`, Mon–Fri) work identically on cloud servers.
- **Outbound HTTP Logging**: Because `install_external_api_logger(app)` hooks `requests`, `curl_cffi`, `urllib`, and `ThreadPoolExecutor.submit`, outbound API calls are automatically audited—prefer standard `requests` / `curl_cffi` sessions and set reasonable timeouts.

### UI & CSS Conventions
- Theme tokens live in `static/css/common.css` under `:root` (Light) and `[data-theme="dark"]` (Dark). Reuse CSS variables (`--bg-card`, `--text-primary`, `--border-color`, `--btn-primary-bg`, etc.) instead of hardcoding colors.
- Wrap monetary figures and share counts with Privacy Mode support so toggling Privacy Mode in the sidebar hides sensitive amounts cleanly.
- If creating a new screener modal with saved expressions, reuse `static/js/modules/custom-query-manager.js` and `/api/custom-queries/<module_name>` rather than duplicating query storage logic.

---

## 3. Verification & Pull Request Checklist

### Useful Verification Scripts
Capital Desk includes utility and verification scripts in `scripts/`:
- `scripts/verify_chart_candles.py` — Validates OHLCV `/api/chart_history` responses across `5m`, `15m`, `1h`, `1d`, `1w`, and `1m` intervals against a running local server.
- `scripts/capture_chart_screenshot.py` — Headless Selenium smoke test (login -> watchlist -> open chart).
- `scripts/verify_backfill_integrity.py` — Checks EOD candle completeness and date uniqueness.

### Before Submitting a PR
1. Verify all modified Python modules compile cleanly (`python -m py_compile ...`) and Flask boots without import/blueprint registration errors.
2. Test both **desktop** and **mobile (`<= 768px`)** layouts in both **Dark** and **Light** themes.
3. Verify role behavior for both an **Admin** user (`Portfolio`) and a **Standard** user (`Paperfolio`).
4. Confirm no personal data, `.env`, or local `.db`/`.json` caches are staged (`git status`).
5. Update relevant documentation in `README.md`, `CHANGELOG.md`, and `docs/` (`api.md`, `database.md`, `architecture.md`, or `user-guide/`) whenever routes, schemas, environment variables, or user workflows change.
