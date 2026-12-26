# FAQ & Troubleshooting

## Frequently Asked Questions

### 1. Why does my account say "Paperfolio" instead of "Portfolio"?
Standard member accounts automatically display **Paperfolio** so members can track simulated portfolios, test strategies, and run analytics safely. **Administrator** accounts see **Portfolio** and also have access to the Admin Control Portal. All portfolio math (weighted-average cost, realized P&L, Short-Term/Long-Term tags, and analytics) works the same way.

### 2. How do I hide my rupee balances when sharing my screen?
Click the **👁️ Privacy Mode** button in the bottom-left sidebar tools (or inside Analytics). All rupee amounts and share quantities immediately display as masked bullets (`₹ ••••••`) until you click it again.

### 3. Can I transfer my watchlists and holdings to another computer or phone?
Yes:
1. Open your **Profile Card** menu at the bottom of the sidebar and click **📥 Backup Data (JSON)**.
2. Copy the downloaded `.json` file to your new device.
3. Sign in on the new device, open the same menu, click **📤 Restore Data (JSON)**, and select your backup file.

### 4. Why do some Momentum Smallcase features or comparisons say historical prices are missing?
Momentum Smallcases and the Multi-Index Comparator use pre-synced historical end-of-day prices (dating back to 2012/2013) stored in MongoDB. Ask an **Administrator** to verify MongoDB connectivity and run a **Stock Closing Prices** sync (or **Benchmark Indices** sync) from `/admin`.

### 5. Why do I get different chart styles when clicking a stock in Watchlists?
Watchlists support three chart engines (**Native Chart**, **TradingView**, and **NSE Chart**). You can switch your preferred chart mode directly inside the Watchlists toolbar.

### 6. How are Short-Term vs. Long-Term holdings classified in my Portfolio?
Capital Desk automatically compares each holding's buy date against today's date: positions held for **less than 365 days** are tagged **ST (Short-Term)** and positions held for **365 days or more** are tagged **LT (Long-Term)**.

---

## Troubleshooting Common Issues

| Issue | Likely Cause & How to Fix It |
| :--- | :--- |
| **Push Notifications won't turn on on iPhone / iPad** | Apple iOS requires web apps to be installed first. Open Capital Desk in **Safari**, tap **Share -> Add to Home Screen**, launch Capital Desk from the new **Home Screen icon**, and then enable Push Notifications. |
| **Push Notifications fail or appear blocked on Desktop** | Check your browser's site permissions (lock/tune icon next to the URL bar) and ensure **Notifications** is set to **Allow**, then toggle Push Notifications off and back on inside **🔔 Notifications**. |
| **"AI Summary" button shows an error or key missing message** | AI summaries (Concalls, PPTs, Official Feeds, Broker Research) require a valid `GEMINI_API_KEY` configured on the server by the administrator. |
| **Offline page appears while browsing** | Your device lost internet connectivity. Capital Desk automatically shows cached quick-access links and will reload automatically as soon as your network reconnects, or you can click **Retry Connection**. |
| **Charts or styles look outdated after an app update** | Hard-refresh the page (`Ctrl+Shift+R` / `Cmd+Shift+R`) or close and reopen the installed PWA so the Service Worker activates the latest cached assets. |
| **Chart drawings didn't appear on another device** | Confirm you are logged into the **same username** on both devices and wait a moment after placing a drawing for the automatic cloud sync to finish. |
