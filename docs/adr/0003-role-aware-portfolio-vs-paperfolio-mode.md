# ADR-0003: Role-Aware `Portfolio` vs. `Paperfolio` Mode via Context + DOM Observer

- **Status**: Accepted
- **Scope**: `app.py` (`inject_user_context`), `modules/common/auth_utils.py`, `static/js/core/app-core.js`, `modules/notifications/card_generator.py`

## Context
Capital Desk serves two distinct user personas on the same deployment:
1. **Administrators** managing real portfolios, system datasets, AI prompts, and push broadcasts.
2. **Standard Members** using the platform for simulated tracking and market intelligence without implying live brokerage execution or exposing admin operational controls.

Duplicating templates and JavaScript modules just to change `"Portfolio"` to `"Paperfolio"` would create high maintenance drift.

## Decision
- Inject `is_admin`, `is_non_admin`, `portfolio_label`, and `portfolios_label` server-side via `inject_user_context()` in `app.py` (used by `index.html`, `sidebar.html`, `offline.html`, and `card_generator.py`).
- Pair server context with `applyPaperfolioText()` and a `MutationObserver` (`initPaperfolioObserver()` in `app-core.js`) that replaces `Portfolio`/`Portfolios` case-preservingly in dynamic DOM text, attributes, `<option>` tags, page titles, and wrapped dialogs for non-admin sessions.
- Guard all `/admin` and `/api/admin/*` routes strictly server-side with `@admin_required`.

## Consequences
- **Positive**: One unified codebase serves both live Portfolio operators and Paperfolio members with zero template duplication.
- **Trade-off**: Developers must ensure code identifiers/API routes stay untouched (notice `app-core.js` targets visible DOM/dialog text while backend API routes remain `/api/portfolios`).
