# ADR-0002: Modular Flask Blueprints with SPA Shell and Jinja ChoiceLoader

- **Status**: Accepted
- **Scope**: `app.py`, `templates/index.html`, `static/js/core/router.js`, `modules/*`

## Context
Capital Desk encompasses 35 distinct financial features (Watchlists, Portfolios, Momentum Quant, Charting, Technical Screeners, Market Pulse, Mutual Funds, Admin). Placing everything into monolithic `routes.py` and `templates/` folders would make navigation, CSS scoping, and feature ownership unmanageable. Conversely, splitting into separate microservices would complicate local `run.bat` onboarding and deployment.

## Decision
- Package each domain as an independent **Flask Blueprint** under `modules/<feature>/` co-locating Python handlers, HTML partials, CSS, and JS.
- Configure `jinja2.ChoiceLoader` in `app.py` to resolve templates across `templates/`, `modules/`, `modules/admin/`, `modules/fundamentals/`, and root.
- Expose module static JS/CSS via `/modules/<path:filename>` while blocking `.py`, `.pyc`, `.db`, `.env`, and `.json`.
- Render all primary screens inside a unified **SPA shell (`templates/index.html`)** managed by `AppRouter` (`static/js/core/router.js`), mapping clean URLs (`/watchlists`, `/portfolios`, `/momentum-smallcases`, etc.) to tab switches and History API state.

## Consequences
- **Positive**: Clean vertical feature slices; single-process deployment; fast tab switching without reloading Chart.js/Lightweight Charts/service-worker context.
- **Trade-off**: `templates/index.html` must include module templates and versioned `?v=` script/stylesheet links carefully to avoid browser/SW cache mismatches.
