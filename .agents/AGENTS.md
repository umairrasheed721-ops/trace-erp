# Workspace Customization Guidelines (AI-Smart & Token-Efficient)

To ensure high-performance, cost-effective, and token-efficient pair programming in this large ERP codebase:

1. **Concise Responses**: Keep all chat communication extremely brief. Summarize actions in 1-2 sentences. Avoid long pleasantries.
2. **Targeted Reading**: When inspecting code, read only the exact line range of interest using [view_file](file:///absolute/path/to/file) rather than viewing full files to conserve context window tokens.
3. **Helper Reuse**: Do not write redundant utility logic. Always check existing helpers in `backend/utils/` and common controllers before writing new code.
4. **Minimal Diffs**: Make targeted edits (using replace_file_content for contiguous changes) instead of rewriting large sections of files.
5. **No Code Re-Summarization**: Do not re-summarize completed code changes or walkthrough contents in chat responses; simply point the user to the updated files or walkthrough.md.
6. **Multi-Store Shopify Safe Sync & Settings Preservation (STRICT)**:
   - Theme ki online customizer settings aur configurations kisi bhi connected store (`tracepk.com`, `1vhrbj-01.myshopify.com`, `72d3a1-e7.myshopify.com`, ya future connected store) par kabhi bhi reset, overwrite, ya cross-contaminate nahi honi chahiye.
   - **Frozen Store Exclusion**: Purana ACE Store (`1i7tnb-bb.myshopify.com`) permanently **FROZEN** hai — is par KABHI bhi theme update, metafield sync, ya push execute nahi karni aur na hi confirmation list mein include karna hai.
   - Before deploying updates to ANY store, the agent MUST run store-aware settings pull (`scratch/pull_theme_settings.js` with target store ID/domain) to fetch and preserve that specific store's latest online `settings_data.json` and section configs.
   - After theme updates, the agent MUST refresh the sanitized master ZIP (`/Users/umairrasheed/Desktop/antigravity/trace-dynamic-theme.zip`) AND sync it to the **Online ERP Theme Server** (`backend/public/downloads/trace-dynamic-theme.zip` + `theme-meta.json` via `npm run build` + `git push origin main`).
7. **Language Preference & Formatting**: Always reply to the user in Roman Urdu (Urdu written in Latin/English script). Explanations ko hamesha bullet points me format karna hai aur comparisons ke liye Roman Urdu markdown tables ka use karna hai.
8. **Brainstorming Mode**: Is session/chat me direct code edit nahi karna jab tak user na kahe. User ki queries aur screenshots ke base par pure focus ke sath brainstorming aur guidance provide karni hai.
9. **Railway Cost & Resource Optimization**: Railway deployment billing ko control me rakhne ke liye agent hamesha code optimize karega:
   - High RAM/CPU leak hone se roko: Unbounded in-memory arrays, redundant background loops, ya fast unthrottled polling loops code me add na karo.
   - Database queries ko indexed, lightweight, aur memory-efficient banao.
   - Node.js garbage collection aur stream handling optimize rakho taake Railway RAM billing ($12+ RAM usage) minimum scale par rahe.
10. **PNL Reports Module — Dual Calculation Architecture (CRITICAL)**:
   - Reports module me PNL calculations **DO NOT** live in one place — they have TWO separate paths:
     - **Daily PNL (📅 Daily PNL view)**: Calculated in `backend/routes/reports.js` (lines ~140-165). Any formula change MUST be applied here.
     - **Monthly PNL (📊 Month Vise view)**: Calculated in `frontend/src/hooks/useReportsData.js` (lines ~279-356) via a `useMemo` monthly `reduce` aggregation. Any formula change MUST ALSO be applied here.
   - **Rule**: Whenever ANY PNL metric formula is changed (e.g. `actualPnl`, `pnl`, `grossProfit`), ALWAYS grep both files for the variable and apply the fix in BOTH locations before building.
   - **Key Metric Formulas**:
     - `Final PNL` = `Gross Profit - Ad Spend - Hybrid Courier - Manual Exp` (uses estimated/hybrid courier)
     - `Actual PNL (Cash)` = `(Payouts Received - CGS) - Ad Spend - Actual Courier - Manual Exp` (uses actual reconciled courier fees)
11. **PNL Reports Module — Code Health & AI-Readability Standard**:
   Whenever ANY change is made to the PNL Reports module, the agent MUST enforce the following code quality standards:
   - **AI-Friendly Comments**: Every formula block in `backend/routes/reports.js` (lines ~140-165) and `frontend/src/hooks/useReportsData.js` (lines ~326-354) MUST have a 1-line comment above it explaining WHAT it computes and WHY. Format: `// 📊 METRIC_NAME: Formula description. Source fields: X, Y, Z`
   - **No Dead Code**: Remove any unused variables, commented-out formula lines, or leftover debug `console.log()` statements before committing.
   - **No Magic Numbers**: Raw numbers like `200` (per-order courier estimate), `0.04` (tax rate), `0.9` (payment diff threshold) MUST be extracted to named constants at the top of the file with a comment explaining them. E.g. `const EST_COURIER_PER_ORDER = 200; // Rs per dispatched order standard rate`
   - **Backfill Zero-Row Parity**: The zeroed-row backfill object in `reports.js` (lines ~248-257) MUST always be updated to match the live computed row shape. If a new field is added to the live result, it MUST also be added to the backfill row with a safe default.
   - **Formula Source Labels**: Each metric variable name MUST clearly imply its source:
     - `deliveredSale` = Shopify delivered orders value
     - `paymentPaid` = Actual payout from courier (bank deposit)
     - `hybridCourierFee` = Est. for unreconciled + actual for reconciled orders
     - `actualCourierFee` = Only reconciled/paid courier fees
   - **Column Visibility & Dynamic Checkbox Standard (CRITICAL)**: Whenever ANY new column or metric is added to the PNL Reports module:
     1. It MUST be registered in `frontend/src/pages/Reports.jsx` inside the `columns` array with its `id`, `label`, and `group`. The `columns` array is the single source of truth for both table rendering and the `⚙️ Columns` visibility checkbox dropdown.
     2. This ensures users can check/uncheck the column from the column-picker and persist custom views across browsers and devices.
     3. It MUST be defined in `COLUMN_INFO` (`PnLMetricsPanel.jsx`) with a clean `description`, `formula`, and `example` so the info tooltip (`i` button) works seamlessly.
     4. If clickable/drillable, it MUST be added to `CLICKABLE_IDS` and have a drilldown branch in `handleDrilldown` (`Reports.jsx`) mapping to Command Center filters.

12. **Courier Status Mapping — 7 Core ERP Statuses Architecture (CRITICAL)**:
   ERP Statuses are strictly limited to **7 Core Statuses** across frontend (`frontend/src/utils/orderUtils.js`) and backend (`backend/routes/status-mappings.js`, `backend/engines/tracking/statusMapper.js`):
   - `Pending`, `Booked`, `In Transit`, `Delivered`, `Returned`, `Return Received`, `Cancelled`

   **Status Hierarchy**:
   | ERP Status | Purpose / Meaning | Example Courier Phrases |
   |---|---|---|
   | `Pending` | Order placed, awaiting booking | Unfulfilled, New |
   | `Booked` | Courier booking generated | Pickup Done, Booked, Confirmed |
   | `In Transit` | Active movement (Forward OR Return journey) | In Transit, Shipped, En Route, Out for Delivery, Attempted, Shipper Advice, Return Initiated, Return In Transit |
   | `Delivered` | Successfully delivered to customer | Delivered, Delivered to Customer |
   | `Returned` | Parcel returned by courier to merchant warehouse | Returned at Merchant Warehouse, Returned to Shipper |
   | `Return Received` | **RESTOCK (MANUAL ONLY)** — Merchant verified & restocked inventory | Never set by auto-sync |
   | `Cancelled` | Order cancelled before dispatch | Cancelled, Void |

   **Key Safety Rules**:
   - Intermediate return statuses (`Return Initiated`, `Return In Transit`, `Shipper Advice`, `Out for Delivery`, `Attempted`) MUST NEVER be separate ERP statuses — all active parcel movement MUST map to `In Transit`.
   - `Return Received` (Restock) is in `DEAD_STATUSES` and MUST NEVER be set automatically by courier sync.
   - `Returned` represents parcels physically arrived back at merchant warehouse (`returned at merchant`).
   - **No Dispatched / Tracked Order at Pending**: Any order that has a assigned `tracking_number` OR a non-empty `courier_status` (e.g. `Attempted`, `Booked`, `In Transit`) MUST NEVER remain at `Pending` ERP status — it MUST automatically be mapped to `In Transit`, `Booked`, `Delivered`, or `Returned`.
   - **Single-Source-of-Truth Status Parity (CRITICAL)**: Reports (`backend/routes/reports.js`) MUST ALWAYS be a 100% exact 1-to-1 mirror of Command Center `delivery_status` (ERP Status). Reports MUST NEVER apply custom override logic or fallback rules that disagree with what is shown in Command Center. If an order's status is wrong (e.g. a Voided order stuck at Pending), the bug MUST be fixed at the data/sync source (updating `delivery_status = 'Cancelled'` in DB via migration) so that BOTH Command Center dropdown AND Reports table reflect `Cancelled` simultaneously.

   **Mandatory Auto-Heal Migration Rule**:
   Whenever a status mapping bug is FIXED (wrong keyword removed or corrected), you MUST ALSO add a new numbered migration in `backend/db/migrations/orders.js` that:
   - Targets all orders already stuck at the wrong `delivery_status` due to the old bug
   - Safely updates them to the correct status
   - NEVER touches orders already at final statuses (`returned`, `return received`, `cancelled`, `delivered`)
   - Logs how many orders were healed (e.g. `✅ [Migration #N] Auto-healed X orders...`)
   
   Template:
   ```js
   // N. Auto-heal orders stuck due to [bug description]
   (db) => {
     try {
       const result = db.prepare(`
         UPDATE orders SET delivery_status = 'CORRECT_STATUS'
         WHERE LOWER(courier_status) LIKE '%affected_keyword%'
         AND LOWER(delivery_status) NOT IN ('returned', 'return received', 'cancelled', 'delivered')
       `).run();
       if (result.changes > 0) console.log(`✅ [Migration #N] Auto-healed ${result.changes} orders.`);
     } catch (e) { console.error('Migration #N failed:', e.message); }
   }
   ```

13. **Product Costing & PO-SKU Architecture Specification**:
   Future implementation of Product Costing & PO Module MUST strictly follow the design specification in `.agents/skills/cost-manager-po-architecture/SKILL.md`:
   - 3-Tier Cascade Lookup (`SKU Primary` -> `Variant ID Backup` -> `Title Key for Ghosts`).
   - 1-Click Shopify Baseline Auto-Sync (`PO-INITIAL-BASELINE` & `PO-GHOST-BASELINE`).
   - Zero-Cost Hard Blocking Guard on booking/confirmation.

14. **Universal Double-Tap Copy & Multi-Courier Live Tracking Standards**:
   - **Universal Double-Click & Touch Double-Tap Copy**: Double-click (or mobile touch `touchend` double-tap < 350ms) MUST trigger quick copy with `copyWithTooltip` across ALL elements (table cells, cards, modals, drawers, tracking timelines, text badges) in the entire ERP. Always check `window.getSelection()` first to preserve user's highlighted text.
   - **Multi-Courier Tracking History Log Parity**: `/api/shipper-advice/live-tracking-history` MUST support ALL integrated couriers (PostEx, Instaworld, Leopards, TCS, LCS, Trax) with automatic key rotation and fallback to DB `tracking_history`. Date strings from Pakistani APIs (`DD/MM/YYYY hh:mm AM/PM`) MUST be parsed using a dedicated `DD/MM/YYYY` regex parser to prevent month/day misinterpretations (e.g. 11/08 being parsed as November 8 instead of August 11).

15. **Production Deployment & Architecture Change Guard (CRITICAL)**:
    - **No Aggressive Gateway or Schema Overhauls Without Isolated Staging Verification**: Never perform mass file consolidation, gateway routing overhauls, or global layout rewrites in a single commit on production.
    - **Strict Pre-Commit Empirical Verification**: Any optimization or simplification MUST be verified locally and via production endpoint testing before committing. If an optimization breaks data loading or layout accessibility, immediately perform a clean git revert to the last verified commit (`git reset --hard <working_hash>`).
    - **Zero-Downtime Resilience**: Core system gateways (`orders-query.js`, `storeAccess.js`, `App.jsx`) MUST maintain fallback defaults so that missing parameters or legacy data shapes NEVER crash the UI or cause 0-row query locks.

16. **Core Layout Component Import Protection Standard**:
    - When editing top-level application containers (`App.jsx`, `AppProvider.jsx`, `Sidebar.jsx`), core layout component imports (`Sidebar`, `Topbar`, `ToastContainer`, `ErrorBoundary`) MUST NEVER be removed, deleted, or mis-replaced.
    - All edits to `App.jsx` MUST preserve the original import headers to guarantee that React layout components are defined at render time.

17. **Middleware & Query Fallback Protocol (Zero 0-Row Locks)**:
    - Express middlewares (`storeAccess.js`, `tenant.js`) and database query filter builders (`orderFilterBuilder.js`, `orders-query.js`) MUST ALWAYS enforce safe fallback defaults (e.g. `rawStoreId || 1`).
    - If a client request omits `store_id` or passes `null`/`undefined`, backend endpoints MUST default to active store `#1` rather than generating `o.store_id = NaN` or returning empty `0-row` results.

18. **3-Point Automated Pre-Push Verification Protocol**:
    - Before pushing any commit to production main branch, the agent MUST run a 3-point automated verification:
      1. Syntax check (`node backend_check.js`).
      2. Frontend bundle build (`npm run build`).
      3. Empirical database query test (`node -e "require('./backend/db')"` / `getOrderFilters` test).
    - If any of the 3 points fails or yields unexpected behavior, the agent MUST fix or revert immediately before calling git push.

19. **Shopify Liquid Theme & CRO Funnel Precautionary Standard**:
    - **No Hardcoded Store Content**: Bank details, wallet labels, prices, or promotion text in Liquid snippets (`snippets/trace-cro-funnel.liquid`, `snippets/trace-cod-checkout.liquid`) MUST NEVER be hardcoded. Always bind them to dynamic Liquid theme settings (`settings.*`) or theme customizer inputs.
    - **Mobile Viewport & Typography Shield (>=320px)**: All buttons, tags, and price badges MUST be responsive down to 320px screens. Avoid fixed-width inline SVGs inside button flex containers that shrink, stretch, or deform text.
    - **Order Payload & Conversion Protection**: Modifications to draft order payloads or WhatsApp conversion links MUST preserve line item quantities, variant IDs, discount percentages, and customer metadata to ensure zero conversion tracking loss.

20. **Idempotent DB Migration & Railway Server Resilience**:
    - All database migrations in `backend/db/migrations/` MUST be strictly idempotent (`IF NOT EXISTS`, safe `try/catch` per migration block). A failing migration must log an error and allow the app server to start smoothly on Railway without crash loops.
    - Unhandled Promise rejections in API routes MUST be caught and handled with standard structured JSON responses `{ success: false, message: '...' }`.

21. **Courier API Resilience & Rate-Limit Guard**:
    - All external courier API requests (PostEx, Leopards, TCS, Trax, LCS, Instaworld) MUST enforce explicit timeouts (e.g. 5000ms max via Axios/Fetch) and key rotation fallbacks. API outages MUST gracefully degrade to cached DB status without throwing unhandled exceptions.

22. **Payment Variance Tolerance Threshold Standard**:
    - The payment variance tolerance threshold is strictly set to **`0.9` PKR** across PNL reports (`backend/routes/reports.js`), Command Center filters (`backend/services/orderFilterBuilder.js`), and Finance Payout Reconciler (`backend/routes/finance/finance-sessions.js`).
    - Any delivered order with `ABS(price - paid_amount) > 0.9` PKR MUST be captured under `UNPAID PAYOUTS` — including positive shortfalls (`price > paid_amount`) and negative surpluses (`paid_amount > price`).

23. **Shopify Order Notes Reconciliation Standard**:
    - Every reconciled payout synced to Shopify MUST include full financial details in the Shopify Order Note:
      - Delivered: `| 💰 COD Rec: YYYY-MM-DD | Ref: CPR-XXX | Amt: X | Charges: Y | Net: Z`
      - Return: `| ↩️ Return Charged: YYYY-MM-DD | Ref: CPR-XXX | Charges: Y`

24. **WhatsApp Bot & Template Variable Protection**:
    - All WhatsApp template placeholders (`{{customer_name}}`, `{{tracking_number}}`, `{{courier_name}}`, `{{order_ref}}`) MUST be sanitized and checked against `null`/`undefined` before invoking WhatsApp API to prevent blank message dispatches.

25. **Payout Reconciliation Duplicate Prevention Protocol**:
    - Quick Reconcile and Payout Session processing MUST enforce strict idempotent duplicate checks on `cpr_reference` or `(order_id, payment_date)` in `recon_logs` to prevent double-recording payments or inflating financial payouts.

26. **24-Hour PNL Delta Tracking & Baseline Snapshot Architecture**:
    - **Month Vise View 24h Delta Badges**: Month Vise View (`useReportsData.js` & `PnLMetricsPanel.jsx`) MUST compare current monthly metrics against the 24-hour baseline snapshot stored in `pnl_daily_snapshots`.
    - **Snapshot Auto-Persistence**: Whenever `monthlyData` is rendered or updated, frontend MUST automatically persist today's monthly snapshot to `/api/reports/snapshots-24h` so that future 24h comparisons always have accurate historical baselines.
    - **Delta Directional Rules**: Positive growth metrics (PNL, Delivered Sale, DEL%) show GREEN for positive diffs (`⚡ +12.5k`), RED for negative diffs (`🔻 -4.2k`). Expense/cost/cancel metrics show RED for positive diffs (`▲ +2k`) and GREEN for negative diffs (`▼ -1k`).
    - **Top-Level Helper Scope Protection**: Render helpers like `render24hBadge` MUST be declared in the top-level component scope (above `if (loading)` or conditional layout blocks like `if (tableLayout === 'vertical')`) so that both Horizontal and Vertical table views can invoke them without `ReferenceError` crashes.

27. **Shopify Theme Push Script — File List Completeness Guard**:
    - `scratch/push_theme_files.js` me har naya edited theme file (`sections/`, `snippets/`, `assets/`) MUST be explicitly added to the upload list before deploying. Never assume a file will be uploaded if it is not listed.
    - After adding any new theme file, ALWAYS verify live rendered HTML (`curl -s "https://tracepk.com/products/..."`) to confirm new markup is present before concluding deployment is done.
    - **Root Cause Pattern**: If a Liquid/JS change is applied but live site shows old markup, FIRST check whether `push_theme_files.js` includes that file — do NOT keep iterating on file content itself.

28. **Shopify Liquid — `file_reference` Video Metafield Extraction Standard**:
    - When Metafield type is `file_reference` pointing to an uploaded Video (`.mp4`), Liquid drop structure is:
      - `metafield.value` → Video object (NOT a URL string, NOT a GID)
      - `metafield.value.sources` → array of `{ url, mime_type, format }` objects
      - `metafield.value.sources.first.url` → direct CDN MP4 URL
    - ALWAYS iterate `.sources` and match `format == 'mp4'` to extract a usable URL.
    - NEVER use `{{ metafield.value }}` directly in `<script>` expecting a URL — outputs GID string (`gid://shopify/Video/...`), not a CDN URL.
    - Railway backend's `app.get('*')` SPA catch-all will intercept any `/api/public/...` calls from Shopify storefront and return `index.html` instead of JSON. For storefront JS, ALWAYS use same-origin Shopify endpoints (`/products/handle.js` or Liquid output variables) instead of Railway public routes.

29. **Sidebar & User Management Single-Source Navigation Standard**:
    - All ERP application pages and routes MUST be registered in the single-source-of-truth registry `frontend/src/utils/navigationItems.js` (`NAV_ITEMS`).
    - Both `Sidebar.jsx` (Navigation Menu) and `Users.jsx` (`RoleAuthorityMatrix`) MUST dynamically import `NAV_ITEMS` from this registry.
    - Whenever a new page or route is added, removed, or renamed, the agent MUST update `navigationItems.js` so that Sidebar navigation and User Management permissions matrix update simultaneously in 100% parity.

30. **Shopify Multi-Store, Deletion & ZIP Scope Confirmation Guard (STRICT MANDATORY)**:
    - The agent MUST NEVER perform ANY action (theme update, feature addition, deletion, metafield removal, CSS/Liquid code edit) without FIRST asking the user for explicit scope confirmation across all active connected stores and physical ZIP files.
    - **Automatic Connected Store Lookup**: All theme deployment scripts (`push_theme_to_all_stores.js`, `pull_theme_settings.js`) MUST dynamically fetch ALL active stores connected in TRACE ERP (`stores` table: Trace Store `tracepk.com`, ACE 2 / ACE STORE `1vhrbj-01.myshopify.com`, Rabbi Trends `72d3a1-e7.myshopify.com`, and any future connected store), **STRICTLY EXCLUDING frozen `1i7tnb-bb.myshopify.com`**.
    - **No Token Confusion**: When a store is connected in TRACE ERP Dashboard, its OAuth token is automatically saved in `stores` DB table. The agent MUST read tokens directly from TRACE ERP database or production API (`/api/public/get-all-stores`) without asking the user for manual `shpat_` tokens.
    - Before touching ANY online store, DB, or theme file, the agent MUST ask the user in Roman Urdu:
      > *"Kya ye action/update/deletion tamam active connected stores aur ZIP par execute karni hai?*  
      > 1. *Trace Store (`tracepk.com`)*  
      > 2. *ACE 2 / ACE STORE (`1vhrbj-01.myshopify.com`)*  
      > 3. *Rabbi Trends (`72d3a1-e7.myshopify.com`)*  
      > 4. *Online ERP Theme Server ZIP (`/downloads/trace-dynamic-theme.zip` on Railway)*"
    - The agent MUST wait for the user's explicit approval ("all", "store 1 only", etc.) BEFORE executing any API call, script, file modification, or deletion.

31. **Production Deployment Static Asset Commitment Guard (STRICT MANDATORY)**:
    - Whenever any change is made to `frontend/src/`, the agent MUST run `npm run build` AND ALWAYS stage the compiled `backend/public/` directory (`git add -A` or `git add backend/public frontend/src ...`) before calling `git push origin main`.
    - Never assume Railway builds frontend static assets automatically; Railway serves the compiled static bundle from `backend/public/`. Uncommitted `backend/public/` assets cause Railway to serve stale JS bundles.

32. **Zero-Deflection & Empirical Production Bundle Verification Guard (STRICT MANDATORY)**:
    - The agent MUST NEVER blame user browser caching, temporary deployment lags, or user error when a user reports a missing feature or unresolved issue. User feedback is treated as ground truth.
    - **Empirical Live Bundle Verification**: Before responding that a task is done or deployed, the agent MUST run an empirical `curl` or bundle inspection on the live production endpoint (e.g. `curl -s https://trace-erp-production.up.railway.app/assets/...`) to verify that the compiled code containing the new feature is physically present in the live HTTP response.
    - If the feature is missing from the live bundle, the agent MUST immediately inspect git status, stage untracked `backend/public/` build artifacts, push to main, and verify live HTTP response again before replying to the user.

33. **Dynamic All-Stores Theme Push Protocol (STRICT MANDATORY)**:
    - The agent has access to ALL active stores connected in TRACE ERP. For ANY theme update, Liquid feature, metafield creation, or fix:
      1. **Auto-Read from Production API**: Fetch active stores dynamically from `https://trace-erp-production.up.railway.app/api/public/get-all-stores?key=trace-erp-deploy-2024` (which automatically excludes frozen store `1i7tnb-bb.myshopify.com`).
      2. **Confirmation First**: Before pushing, ALWAYS ask user in Roman Urdu to confirm which active stores to target (e.g., "Kya yeh update tamam active stores par push karni hai? 1. Trace Store (`tracepk.com`), 2. ACE 2 / ACE STORE (`1vhrbj-01.myshopify.com`), 3. Rabbi Trends (`72d3a1-e7.myshopify.com`), 4. Physical ZIP"). NEVER include frozen `1i7tnb-bb.myshopify.com`.
      3. **Use Central Push Script**: Always use `scratch/push_theme_to_all_stores.js` for theme file deployments. Supports any file list via CLI args: `node scratch/push_theme_to_all_stores.js snippets/trace-cro-funnel.liquid assets/cart-drawer.js`. No-args = default files.
      4. **Online ERP Theme Server ZIP Update**: After every push, update the sanitized master ZIP (`/Users/umairrasheed/Desktop/antigravity/trace-dynamic-theme.zip`) using `zip -r` + `themeJsonSanitizer`, then sync to the **Online ERP Theme Server** (`backend/public/downloads/trace-dynamic-theme.zip` + `theme-meta.json`) and push to Railway (`origin main`).
      5. **No Hardcoded Tokens**: NEVER hardcode `shpat_` tokens in new scripts. Always read from DB or production API.
      6. **New Store Auto-Discovery**: If a new store is connected to TRACE ERP (added to `stores` table), it will automatically be included in all future pushes without any script changes (unless listed in `FROZEN_THEME_STORE_DOMAINS`).

34. **New-Store Theme Upload Safety — No Store-Hosted File References (STRICT MANDATORY)**:
    - **Root Cause (ACE 2 incident)**: `templates/index.json` contained `"video": "shopify://files/videos/....mp4"` (Trace store's Files library). On a new store Shopify rejects it (`Setting 'video' value does not point to an applicable shopify-hosted video resource`), `index.json` silently fails to import, and the **homepage returns 404** while other pages (collections, pages) still work.
    - **Source of truth helper**: `backend/utils/themeJsonSanitizer.js` (`stripStoreFileRefs`, `sanitizeThemeJsonString`, `isInvalidFileRefError`). It blanks `shopify://files/videos|models` and `shopify://shop_videos` refs. ALWAYS reuse it — never write a new sanitizer.
    - **Where it is enforced (all locations)**:
      1. Master ZIP `/Users/umairrasheed/Desktop/antigravity/trace-dynamic-theme.zip` — JSON in `templates/`, `sections/`, `config/` is sanitized. When refreshing the ZIP use `shopify_theme/package_clean_theme.js` logic OR (if it hangs on git) unzip → run `sanitizeThemeJsonString` on those JSON files → `zip -r`. NEVER ship a ZIP with `shopify://files/videos` refs.
      2. `backend/routes/index.js` (`upload-theme-asset`, `deploy-theme-all`) — auto-retry once with blanked refs on the Shopify "shopify-hosted" error.
      3. `scratch/push_theme_to_all_stores.js` — same auto-retry.
    - **NEVER sanitize the local source `shopify_theme/` or push sanitized JSON to a store that already owns those videos** (e.g. Trace, ACE Store) — that would wipe its homepage videos. Sanitizing is for ZIP / new-store uploads only (the retry only triggers on the Shopify error, so existing stores are safe).
    - **Post-upload check (mandatory for every NEW store)**: `curl -s -o /dev/null -w "%{http_code}" https://<store-domain>/` MUST be `200`. If `404` while `/collections/all` is `200`, FIRST suspect a rejected `templates/index.json` (check asset error), not caching.
    - After fixing a new store, tell the user which sections lost their media (e.g. hero video slider) so they can re-add store-specific videos in Theme Editor.

35. **Synchronous Date Preset & Filter Initialization Standard (CRITICAL)**:
    - Whenever a page or component utilizes a default date preset (e.g. `Last 30 Days`, `Today`, `This Month`), the `startDate` and `endDate` states MUST be computed and initialized synchronously on component declaration:
      `const [startDate, setStartDate] = useState(() => computePresetDates('LAST_30_DAYS').startDate)`
      `const [endDate, setEndDate] = useState(() => computePresetDates('LAST_30_DAYS').endDate)`
    - **Forbidden Pattern**: NEVER initialize `startDate` and `endDate` to empty strings `''` and attempt to populate them inside an async mount `useEffect(() => { handlePresetChange(...) }, [])`. This causes the initial fetch to fire with blank dates, triggering un-filtered / all-time database or Shopify API queries.

36. **Scoped Tab Badge & Filter Parity Standard (CRITICAL)**:
    - Every tab button's numeric badge (e.g. `🔴 True Abandoned (16)`, `🚫 Handled / Dismissed (0)`) MUST reflect the exact count of items matching that tab within the **current active date, store, and channel filters**.
    - **Forbidden Pattern**: NEVER bind a tab badge to a global/unscoped array length (e.g. `badge: dismissedIds.length`) if the table content underneath is filtered by date or store. Badge numbers MUST match the number of visible items when that tab is clicked to prevent confusing 0-row UI states.

37. **Operational & Workflow State DB Persistence Standard**:
    - Any ERP state that represents team operational actions (e.g. marking checkouts/orders as handled/dismissed, custom recovery templates, call notes, manual restock flags) MUST NEVER rely solely on browser `localStorage`.
    - Every operational action must be backed by a dedicated SQLite database table with `store_id` scoping (e.g. `abandoned_templates`, `abandoned_dismissed`), ensuring changes persist across laptops, mobile devices, team members, and cache clears.
    - `localStorage` may only be used as a client-side optimistic cache or for personal UI preferences (e.g., dark mode toggle, table density).

38. **Universal Store Isolation (`store_id` Scoping)**:
    - Every newly created database table, migration, API endpoint, query, and localStorage key that holds merchant or order data MUST be explicitly scoped by `store_id`.
    - No operational workflow, dismissal list, or template configuration may ever be stored globally across multiple connected stores.

39. **Actionable Empty States & Contextual Guidance Standard**:
    - When a filter or tab produces 0 results but records exist outside the current filter/date range, the UI MUST NOT show a dead generic "No Data Found" screen.
    - It MUST provide a contextual banner explaining where the records are (e.g., *"You have 4 dismissed checkouts in older dates"*) along with a 1-click action button (e.g., `[📅 Switch to All Time]` or `[🧹 Clear Filter]`).

40. **Shopify 250-Item Hard Limit & Silent Truncation Guard**:
    - Shopify REST API endpoints (`/checkouts.json`, `/orders.json`) enforce a hard maximum limit of 250 items per request.
    - When fetching data from Shopify:
      - If the response returns exactly 250 records, the agent and UI must account for potential data truncation (e.g. notifying the merchant to narrow the date range or implementing pagination/cursor handling).
      - Never assume a single 250-limit call represents complete historical data for high-volume stores without date bounds.

41. **Local CPU & Large SQLite File Search Guard (STRICT MANDATORY)**:
    - `backend/trace_erp.db` (and `.db-wal` / `.db-shm` / `.sqlite` files) is **5+ GB**. Running recursive `grep -rn` across `backend/` or the workspace root without excluding database/binary/build files saturates CPU cores (90%+ per process) and stalls background tasks on macOS.
    - **Mandatory Search Rules for ALL Agents & Subagents**:
      - Prefer `rg` (ripgrep) or targeted code subdirectories (`backend/routes/`, `backend/engines/`, `backend/services/`, `frontend/src/`).
      - Whenever `grep -r` or `grep -rn` is used, ALWAYS pass:
        `--exclude="*.db" --exclude="*.db-*" --exclude="*.sqlite*" --exclude="*.zip" --exclude-dir=node_modules --exclude-dir=public --exclude-dir=.git --exclude-dir=dist`
      - NEVER run bare `grep -rn <pattern> backend/` or `grep -rn <pattern> .`.

42. **Smart Model Selection & Quota Guard (STRICT MANDATORY)**:
    - Whenever the user explicitly writes `"check model"` in a prompt OR assigns a complex/multi-file task (`3+ files` or deep architecture/math/AI logic), the agent MUST analyze the task BEFORE writing code or running edits, recommend the best model balancing **minimum quota, speed, and accuracy**, and ask for user confirmation first:
      - **Simple / 1–2 file UI tweaks, labels, CSS, quick lookups**: `Gemini 4 Hydrogen (Low)` (fastest, lowest quota).
      - **Medium / 2–4 file features, standard React/Node CRUD, filters, bug fixes**: `Gemini 4 Carbon (Medium)` (balanced speed & accuracy).
      - **Complex / 3+ files, deep financial/PNL/ledger/AI prompt architecture, tricky root-cause debugging**: `Claude Sonnet 5.5` or `Gemini 4 Neon` (or `Claude Opus 5.5` for critical multi-layer architecture).
    - Present a brief 2-line Roman Urdu recommendation (e.g. *"Is task ke liye `<Model>` best rahega (reason: ...). Kya isi par start karun ya aap model switch kareinge?"*) and wait for confirmation before executing.

43. **Desktop & Mobile UI 100% Feature Parity & Dual Camera/Gallery Standard (STRICT MANDATORY)**:
    - **Zero Desktop/Mobile Drift**: Whenever ANY feature, form field, entry type (e.g., Sale Return / Maal Wapsi, Vendor Return, Manager Dropdown, Dual Manager, Verification, Filters, Quick Actions), or bug fix is added or discovered missing in ONE interface (Desktop OR Mobile PWA — e.g., `WholesaleBillsSection.jsx` vs `WholesaleMobileApp.jsx`), the agent MUST proactively audit the counterpart UI and implement the feature in **BOTH Desktop UI AND Mobile PWA UI** in the exact same commit — NEVER ship a feature on only one surface.
    - **Mandatory Dual Photo Attachment (Camera + Gallery) on Mobile**: NEVER place `capture="environment"` on the sole `<input type="file" accept="image/*" />` of any mobile form or modal (doing so blocks Android/iOS users from selecting existing photos from their phone Gallery). Every mobile image attachment control MUST provide **BOTH** explicit **`📸 Camera`** (`capture="environment"`) AND **`🖼️ Gallery`** (no `capture` attribute) options (or a plain `accept="image/*"` picker that lets the OS show both Camera & Gallery).

44. **Unslop UI/Design Craft Skill — Proactive Ask-First Protocol (MANDATORY)**:
    - Installed Skill: `.agents/skills/unslop/SKILL.md` (`heydamir/unslop`). Also mirrored in `.agents/rules/unslop-design-guard.md` so it is never truncated.
    - **NEVER Auto-Run Blindly**: The agent MUST NEVER run `unslop` automatically or silently redesign any screen without explicit user confirmation.
    - **Proactive Ask-First When Useful**: Whenever building, redesigning, or polishing a screen where visual craft genuinely helps — specifically (1) **Shopify Storefront / Theme Sections, CRO Funnels, Landing or Product Pages**, (2) **Customer-Facing Portals / Public Tracking / Email Templates**, or (3) **Mobile PWA & New UI Pages/Modals** showing generic AI-slop tells (excess neon gradients, crowded emoji labels, uneven spacing) — the agent MUST proactively ask the user in 1 concise Roman Urdu line BEFORE running it:
      > *"💡 Is screen/page par **Unslop Design Skill** kaam aa sakta hai (clean spacing, colors aur human-designed polish ke liye). Kya main is par Unslop run karun ya current functional UI theek hai?"*
    - **Skip Asking On Non-Visual Work**: Do NOT ask about `unslop` for backend APIs, DB migrations, PNL math fixes, courier sync, or small ERP bug/filter fixes.
    - **ERP Operational Guard**: Even if approved on an internal ERP screen, NEVER remove critical color-coded financial/status badges (`✅ Paid`, `🔴 Mismatch`, `⏳ Hold`, `LENE/DENE` highlights, dense numbers) that operators depend on for fast scanning.


