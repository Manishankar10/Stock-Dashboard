# ADR-0004: Dual-Engine Push Notifications (VAPID + FCM v1) and Offline PWA

- **Status**: Accepted
- **Scope**: `modules/notifications/`, `static/manifest.json`, `static/sw.js`, `static/firebase-messaging-sw.js`, `static/js/core/pwa.js`, `static/js/core/push-notification-client.js`, `templates/offline.html`

## Context
Users expect mobile-app-like access, offline resiliency during spotty connections, and rich visual alerts (daily Gold/Silver rates, Portfolio P&L digests, Watchlist Top-N gainers, Quarterly Results) across desktop Chrome/Edge, Android, and iOS Home-Screen PWAs. Relying solely on Firebase requires external Firebase configuration before any push works, whereas pure VAPID lacks FCM token management where Firebase is preferred.

## Decision
- Implement a **Progressive Web App** (`manifest.json` + `/sw.js` with Network-First API/navigation fallback to `/offline` and Stale-While-Revalidate static assets).
- Implement a **Dual-Engine Push Dispatcher (`fcm_service.py`)**:
  1. Native **RFC 8292 Standard WebPush (`pywebpush`)** using auto-generatable EC P-256 VAPID keys (`admin/notifications/generate-vapid-keys`).
  2. **Firebase Cloud Messaging v1 (`firebase_admin`)** multicast batching (chunks of 500) when service-account credentials are configured.
- Render visual notification summaries server-side via **Pillow (`card_generator.py`)** as 882px PNG cards and implement dual-stage `showNotification` fallback in the Service Worker for locked-screen reliability.

## Consequences
- **Positive**: Push notifications work out of the box with 1-click VAPID key generation even without a Firebase project, and upgrade seamlessly when FCM is configured.
- **Trade-off**: Client subscription logic (`push-notification-client.js`) must handle VAPID key matching, iOS standalone PWA detection, and legacy SW scope cleanup cleanly.
