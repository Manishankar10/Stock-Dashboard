# Architecture Decision Records (ADRs)

This directory documents key architectural and engineering decisions made in **Capital Desk**, capturing the context, decision, and trade-offs so future engineers understand *why* the platform is structured the way it is.

| ADR | Title | Status |
| :--- | :--- | :--- |
| [ADR-0001](0001-hybrid-mongodb-sqlite-json-persistence.md) | Hybrid MongoDB Atlas, SQLite, and Atomic JSON Persistence | Accepted |
| [ADR-0002](0002-modular-flask-blueprints-and-spa-shell.md) | Modular Flask Blueprints with SPA Shell and Jinja ChoiceLoader | Accepted |
| [ADR-0003](0003-role-aware-portfolio-vs-paperfolio-mode.md) | Role-Aware `Portfolio` vs. `Paperfolio` Mode via Context + DOM Observer | Accepted |
| [ADR-0004](0004-dual-engine-push-notifications-and-pwa.md) | Dual-Engine Push Notifications (VAPID + FCM v1) and Offline PWA | Accepted |
| [ADR-0005](0005-multi-source-market-data-and-ai-caching.md) | Multi-Source Market Data Fallbacks and SHA256-Cached Gemini AI Prompts | Accepted |
| [ADR-0006](0006-isolated-daily-rebalance-and-mongo-closing-prices.md) | Isolated Daily Rebalance Engine & MongoDB-Only EOD Closing Prices | Accepted |
