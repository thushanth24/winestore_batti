# Regal Wine feature verification checklist

Source: `C:\Users\THUSHANTH\Downloads\Regal_Wine_Feature_Overview_Updated.pdf` (7 pages, December 2026 edition).
Extracted: 2026-12-04.

This checklist covers all 21 selected features and six centralized registers described in the PDF. Original feature numbers are preserved; 12, 16, 17, 19 and 22 are not present in the source. The document is treated as a statement of expected capabilities, not as instructions to execute actions.

## Verification rules

All items start unverified. This extraction does not establish that any feature exists or works.

- **Built:** mark `[x]` only after locating the relevant UI, application logic, database structures and integrations as applicable.
- **Works:** mark `[x]` only after a successful functional test with recorded evidence. Code presence alone does not establish success.
- **Evidence / result:** record code references, test steps, expected versus actual results, test date/environment and any defect. Use `Missing`, `Partial`, `Failed` or `Blocked: reason` when appropriate; leave the relevant checkbox unchecked.
- Verify persistence and resulting stock, cash, ledger or audit entries where applicable. Include invalid input and unauthorized access checks for sensitive actions.
- Test external channels, physical hardware, scheduled jobs, offline synchronization and recovery in a suitable environment. Mark unavailable prerequisites as blocked.
- Optional or configurable capabilities are identified below. Record applicability explicitly rather than silently treating them as passed.

Test environment: _Not yet recorded_  
Tester / date: _Not yet recorded_  
Overall status: **Existence review complete for all 21 features and six registers. Full functional verification remains open.**

## 1. POS & Sales Management — PDF page 2

Rechecked on 2026-12-04 using current source, a read-only check of the live database, and earlier rollback results documented in [the deployment runbook](ADMIN_SECURITY_DEPLOYMENT.md). Overall coverage is **partial**. Works boxes require a functional test of the complete check.

Implementation update on 2026-12-05. The local POS can hold and resume unfinished bills. New database migrations enforce manager approval for staff discounts, returns, empty-bottle transactions and credit sales, and finish completed-sale reversals. Rollback validation exercised discount approval, rejection after the approved bill changed, checkout retries, and cash reversal with stock restoration. The migrations await deployment and Chrome verification of the new workflows. [Deployment notes](ADMIN_SECURITY_DEPLOYMENT.md#pos-feature-1-rollout)

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 1.01 | Cashier can find products by lookup and barcode scanning and control cart contents and quantities. | [x] | [ ] | POS search, barcode/SKU input and cart quantity controls in `POSPage.tsx`. |
| 1.02 | Cash payments complete correctly with accurate totals and change. | [x] | [ ] | Staff Chrome session showed Rs 200 change for Rs 1,000 tendered on an Rs 800 bill, both on the sale panel and on the cash keypad. The browser sale was cleared before posting. Earlier rollback test covered cash sale posting. |
| 1.03 | Card payments complete and are recorded under the correct payment method. | [x] | [ ] | Staff Chrome session showed the exact Rs 800 due for Seylan and hid cash entry, quick amounts and change. The browser sale was cleared before posting. Earlier rollback tests covered posting for Seylan and DFCC. |
| 1.04 | Split payments reconcile to the bill total. | [x] | [ ] | POS sends cash plus the remaining card amount. Checkout validates the sum. |
| 1.05 | Credit payments create the correct customer balance and transaction records. | [x] | [ ] | POS selects a credit customer. Checkout records the sale and updates the customer's balance and ledger. |
| 1.06 | Bills can be held and resumed without losing contents or duplicating sales. | [x] | [ ] | Hold Bill and Held Bills save and reopen drafts on the same register and cashier account. Verified by typecheck. Chrome verification remains open. |
| 1.07 | Cashiers can apply permitted discounts; restricted discounts require approval. | [x] | [ ] | New checkout requires manager approval for staff discounts. A rollback test rejected an unapproved discount and a change to the approved bill. Awaiting deployment. |
| 1.08 | Returns update sale, payment and inventory records correctly. | [x] | [ ] | POS supports returns and refunds through checkout. The backend records returned quantities, stock changes and applicable payments. |
| 1.09 | Exchanges correctly account for replacement items, stock and price differences. | [x] | [ ] | Checkout accepts both sale and return lines and calculates the net amount. |
| 1.10 | Empty-bottle purchases record quantities and payment effects correctly. | [x] | [ ] | POS supports bottle payouts. Checkout records bottles and associated payments. |
| 1.11 | Cancellations apply the correct reversal and require manager approval where configured. | [x] | [ ] | Pending-bill cancellation is live. The completed-bill reversal passed a rollback check for a cash sale in an open drawer. Cash reversals require the original drawer to be open. Awaiting deployment. |
| 1.12 | Sensitive POS actions enforce manager approval. | [x] | [ ] | The new checkout wrapper requires bill-specific approval for staff discounts, returns, exchanges with returned items, empty bottles and credit. Discount approval passed rollback validation. Awaiting deployment. |
| 1.13 | Transactions work during temporary connection loss and synchronize correctly after reconnection. | [x] | [ ] | Local queue and sync logic in `offlinePos.ts`. Earlier rollback tests covered server retry idempotency. Browser disconnect/reconnect remains unverified. |

## 2. Product Management — PDF page 2

Reviewed the catalog, cashier search, Excel price import and live database schema on 2026-12-04. Overall coverage is **partial**.

Implementation update on 2026-12-05. Product availability and safer bulk price import are implemented locally. Rollback checks confirmed inactive sale rejection, returns, import access restrictions, stale preview rejection and all-or-nothing writing. Live rollout and browser checks remain open.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 2.01 | Administrators can add and update names, categories, SKUs, barcodes, prices and images. | [x] | [ ] | Catalog form inserts and updates all six fields and supports image uploads. The live schema contains the corresponding fields. [Catalog](../src/pages/staff/ProductsPage.tsx#L198) |
| 2.02 | Active/inactive product status is saved and respected by selling workflows. | [x] | [ ] | Catalog availability switch, POS filtering and a database sale-line guard are implemented. Inactive products remain returnable. The database guard passed rollback validation. Awaiting deployment. [Product availability migration](../supabase/migrations/20261205020000_product_availability_and_price_import.sql) |
| 2.03 | Product organization supports cashier search and consistent selling prices. | [x] | [ ] | POS supports category browsing and name, SKU and barcode lookup. Checkout calculates totals from stored product prices. [POS](../src/pages/pos/POSPage.tsx#L423), [Checkout](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L88) |
| 2.04 | Structured Excel imports update prices in bulk with correct product matching and input validation. | [x] | [ ] | Preview matches by name and category and flags ambiguous or repeated rows. The import applies selected changes atomically and rejects stale previews. Database write behavior passed rollback validation. Awaiting deployment. [Price Import](../src/pages/admin/PriceImportPage.tsx#L66) |

## 3. Inventory Management — PDF page 2

Reviewed the inventory screens, stock update code and live database schema on 2026-12-04. Overall coverage is **partial**.

Implementation update on 2026-12-05. Atomic receiving, staff damage sync and unified movement history are implemented locally. Rollback checks covered receipt creation, edits, duplicate retries, negative-stock rejection, POS and admin damage, and movement records. Deployment and browser verification remain open.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 3.01 | Available quantities and stock movement history reflect store operations. | [x] | [ ] | Shelf Stock shows a unified history of actual stock changes from migration onward. Earlier records remain in their existing reports. [Movement History](../src/components/manager/InventoryMovementHistory.tsx) |
| 3.02 | Purchases and goods receiving increase stock appropriately without double counting. | [x] | [ ] | Receipt and stock changes save together. Retrying the same receipt write applies the stock adjustment once. Purchase orders remain part of Feature 4. [Inventory migration](../supabase/migrations/20261205030000_inventory_receiving_and_movements.sql) |
| 3.03 | Sales, returns and exchanges apply the correct stock changes. | [x] | [ ] | Live checkout deducts sold quantities and adds returned quantities. Earlier rollback checks covered sales and retry idempotency. Returns and exchanges remain unverified end to end. [Checkout](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L161) |
| 3.04 | Damages and authorized adjustments update stock with traceable movement records. | [x] | [ ] | The new migration adds staff damage sync and records damage and approved stock-count changes with their references. POS and admin damage passed rollback validation. Awaiting deployment. [Inventory migration](../supabase/migrations/20261205030000_inventory_receiving_and_movements.sql) |
| 3.05 | Physical counts support discrepancy review and investigation. | [x] | [ ] | Stock Update compares previous and actual quantities and supports saving and approving counts by session. The required tables and functions exist live. [Stock Update](../src/pages/staff/StockUpdatePage.tsx#L340) |
| 3.06 | Low-stock visibility identifies products requiring attention. | [x] | [ ] | Shelf Stock flags products with 1–10 units as low stock and shows out-of-stock products separately. [Shelf Stock](../src/pages/admin/StockOverviewPage.tsx#L259) |

## 4. Purchasing & Invoice Management — PDF page 2

Reviewed Add Purchase, purchase exports and the live database schema on 2026-12-04. Overall coverage is **partial**. The app records product receipts by quantity and date. Supplier purchasing and invoice management are missing.

Implementation update on 2026-12-05. The local Supplier Purchasing workspace adds orders, partial receiving, itemized invoices, payments and a monthly invoice register. Rollback checks verified authorization, receipts, retries, invoice totals and payment limits. Deployment and browser verification remain open.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 4.01 | Purchase orders support supplier selection, products, quantities and purchase costs. | [x] | [ ] | The workspace creates numbered orders linked to a supplier and stores quantities and estimated unit costs. [Supplier Purchasing](../src/pages/admin/SupplierPurchasingPage.tsx) |
| 4.02 | Goods receiving links purchasing records to stock movements. | [x] | [ ] | Receiving posts an invoice and inventory receipt together. Partial receiving and over-receipt protection passed rollback validation. |
| 4.03 | Supplier invoices store book number, invoice number, date and supplier. | [x] | [ ] | Invoices store those fields and link to the order and receipt. Duplicate invoice numbers are rejected for the same supplier. |
| 4.04 | Invoice lines record products, quantities, pre-VAT values, applicable VAT and accurate totals. | [x] | [ ] | Stores invoiced unit costs and entered VAT amounts by line, then computes pre-VAT, VAT and grand totals. Rollback checks confirmed the calculations. Tax rules are outside this workflow. |
| 4.05 | Invoice payment status reflects settlements. | [x] | [ ] | Records dated payments by method. The register derives unpaid, part paid and paid states from actual settlements. Retries and payment limits passed rollback checks. |
| 4.06 | Monthly invoice registers and subtotals match source invoices. | [x] | [ ] | Monthly register and CSV read saved invoices and display totals. Browser export and visual checks remain open. |
| 4.07 | Replenishment, stock movements and purchasing expenditure link without duplicate entry. | [x] | [ ] | Order, invoice, stock receipt, movements and payments share references. Retrying receiving does not add stock twice. [Supplier purchasing migration](../supabase/migrations/20261205040000_supplier_purchasing.sql) |

## 5. Customer & Credit Management — PDF page 3

Reviewed the manager credit workspace, staff POS and live database schema on 2026-12-04. Overall coverage is **partial**.

Implementation update on 2026-12-05. The local app adds customer history and contact editing, partial credit at checkout, and staff repayments. Rollback checks covered linked paid sales, partial credit, cash and card repayments, retries, overpayment rejection, drawer totals and manager history access. Deployment and Chrome verification remain open.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 5.01 | Customer profiles store contact details and show purchase history. | [x] | [ ] | The manager History panel lets authorized users edit contact details and see paginated linked purchases and credit entries. Staff may attach a customer to a paid bill. Earlier bills without a customer link cannot be attributed. [Customer history](../src/components/manager/CreditCustomerHistory.tsx) |
| 5.02 | Credit limits and outstanding balances are maintained correctly. | [x] | [ ] | Managers can set a limit during account creation. Checkout checks the limit and records the new balance and ledger entry. [Checkout](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L123) |
| 5.03 | Full and partial credit sales update the correct customer account. | [x] | [ ] | Staff POS supports full or partial credit with cash, Seylan or DFCC for the remainder. The same bill-specific manager approval applies. A rollback test confirmed that the customer balance increased by the credit portion only. |
| 5.04 | Repayments reduce balances and appear in account activity. | [x] | [ ] | The new drawer function records cash or card collections against the cashier's session and customer ledger, handles unchanged retries and rejects overpayments. Only cash collections increase expected drawer cash. [Credit migration](../supabase/migrations/20261205050000_customer_credit_workflows.sql) |
| 5.05 | Authorized staff can review amounts due and unsettled balances. | [x] | [ ] | Managers can review account balances and the total outstanding. Staff see the amount due when selecting an active credit customer in POS. [Manager balances](../src/pages/manager/ManagerPage.tsx#L1506), [POS customer picker](../src/pages/pos/POSPage.tsx#L1547) |

## 6. Financial, Expense & Daily Cash Management — PDF page 3

Reviewed finance reports, expense entry, drawer closing and the live database schema on 2026-12-04. Overall coverage is **partial**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 6.01 | Cash/card collections, credit repayments and other income are recorded correctly. | [ ] | [ ] | Partial. Cash/card collections, manager credit repayments and other income have recording paths. The staff drawer repayment function is missing live. [Manager finance](../src/pages/manager/ManagerPage.tsx#L875) |
| 6.02 | Expenses and payment adjustments record the correct financial effects. | [ ] | [ ] | Partial. Expenses can be recorded and included in reports. The completed-transaction correction screen calls a reversal function missing from the live database. [Expenses](../src/pages/admin/OtherExpensePage.tsx#L175), [Corrections](../src/pages/management/TransactionCorrectionsPage.tsx#L52) |
| 6.03 | Expense categories are configurable; cash and non-cash entries are distinguished. | [ ] | [ ] | Partial. Expenses have labels and the manager screen offers preset choices. No configurable category list or expense payment-method field was found. [Expense choices](../src/components/manager/OtherExpenseManager.tsx#L29) |
| 6.04 | Debit/credit ledgers and monthly/annual summaries reconcile to transactions. | [ ] | [ ] | Partial. Customer credit has a ledger, and reports support date ranges. No general debit/credit ledger or dedicated monthly and annual reconciliation summaries were found. [Date-range reports](../src/pages/admin/ReportsPage.tsx#L300) |
| 6.05 | Denomination and coin counts produce accurate automatic cash totals. | [ ] | [ ] | Missing. The drawer form accepts one counted total. No note or coin counts were found. [Cash Drawer](../src/components/pos/CashierSessionGate.tsx) |
| 6.06 | Opening and closing balances flow correctly through daily reconciliation. | [ ] | [ ] | Partial. Opening and closing amounts are stored per drawer, and business-day totals are separate. Management reconciliation calls `reconcile_cashier_session`, which is missing live. [Cashier Sessions](../src/pages/management/CashierSessionsPage.tsx#L30) |
| 6.07 | Safe cash and next-day pay-in are recorded and reconciled. | [ ] | [ ] | Missing. Drawer cash in/out can be recorded, but no dedicated safe cash or next-day pay-in workflow or schema fields were found. |
| 6.08 | Expected versus actual cash differences are calculated correctly. | [x] | [ ] | The live close function stores actual minus expected cash. Earlier rollback validation verified a balanced close after cash movements. [Drawer closing](../supabase/migrations/20261123020000_stage4_5_cashier_sessions.sql#L159) |
| 6.09 | Purchase costs and supplier payments link to financial records. | [ ] | [ ] | Missing. Purchase records store quantities and dates. The live schema has no purchase cost or supplier payment records to link. |

## 7. Dashboard & Reports — PDF page 3

Reviewed the Dashboard, Store Reports, manager reports and export code on 2026-12-04. Overall coverage is **partial**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 7.01 | Management dashboards show transactions, payment methods and sales trends. | [x] | [ ] | The admin Dashboard charts completed POS sales. The manager report shows payment totals by method. [Dashboard](../src/pages/Dashboard.tsx#L54), [Manager report](../src/pages/manager/ManagerPage.tsx#L1687) |
| 7.02 | Best-selling products, stock movements, damages and credit activity match underlying records. | [ ] | [ ] | Partial. The manager daily report sorts products by revenue. Damage reporting, stock-count history and recent customer credit activity exist. No unified stock movement report was found. [Daily product ranking](../src/pages/manager/ManagerPage.tsx#L986), [Credit activity](../src/pages/manager/ManagerPage.tsx#L1595) |
| 7.03 | Date filters consistently limit dashboard and report results. | [x] | [ ] | Dashboard and Store Reports apply date ranges to sales and other dated report data. Inventory cards show current quantities, and the manager daily report uses today/yesterday. [Dashboard](../src/pages/Dashboard.tsx#L54), [Store Reports](../src/pages/admin/ReportsPage.tsx#L106) |
| 7.04 | Downloadable PDF and spreadsheet reports contain accurate, readable results. | [x] | [ ] | Dashboard and Store Reports offer PDF downloads. Store Reports also exports spreadsheet-compatible CSV. Shelf Stock exports native Excel files. Export readability and totals remain unverified. [Sales PDF](../src/pages/admin/ReportsPage.tsx#L376), [CSV export](../src/components/DataExport.tsx#L81), [Shelf Stock Excel](../src/pages/admin/StockOverviewPage.tsx#L196) |

## 8. Administration & Security — PDF page 3

Reviewed route guards, admin screens and live database and Edge Function metadata on 2026-12-04. Overall coverage is **partial**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 8.01 | Staff, manager, admin and super-admin roles enforce their intended access. | [x] | [ ] | Route guards use all four roles and checkout checks the active user's role server-side. Full role coverage remains unverified. [Routes](../src/App.tsx#L78), [Checkout](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L36) |
| 8.02 | PIN sign-in works for eligible accounts and rejects invalid attempts. | [x] | [ ] | Live four-digit PIN sign-in was previously verified with seeded staff, manager and admin accounts. This review checked deployment metadata. Invalid and inactive-account flows remain unverified end to end. [Runbook](ADMIN_SECURITY_DEPLOYMENT.md) |
| 8.03 | Protected screens and permission checks prevent unauthorized operations, including direct requests. | [x] | [ ] | Route guards and server-side permission checks exist. The full set of direct requests and roles was not exercised. [Route guard](../src/components/ProtectedRoute.tsx#L63) |
| 8.04 | Account activation status controls access. | [ ] | [ ] | Partial. The app checks the active flag. The User Management screen calls `manage_user_account` for edits and activation changes and `admin-create-user` for creation. Both are missing from the live deployment. [User Management](../src/pages/admin/UserManagementPage.tsx#L88), [Auth](../src/hooks/useAuth.tsx#L195) |
| 8.05 | Approval controls and rate limiting are enforced. | [ ] | [ ] | Partial. Live PIN rate-limit storage and resolver exist. Manager approval applies to older pending bills, while current staff checkout completes transactions directly. Live lockout behavior was not exercised. |
| 8.06 | Audit history identifies sensitive actions and responsible users. | [ ] | [ ] | Partial. The live database has role-change audit records. The operational audit and account audit tables and the audit retention function used by the newer screen are missing live. [Audit Logs](../src/pages/admin/AuditLogsPage.tsx#L67) |
| 8.07 | Administrative settings and device oversight are available to authorized users. | [x] | [ ] | Manager PIN settings and Device Health are present. The live database has monitoring, heartbeat and official-device registration functions. [Settings](../src/pages/admin/SettingsPage.tsx#L19), [Device Health](../src/pages/admin/DeviceHealthPage.tsx#L116) |

## 9. Barcode & Hardware Integration — PDF page 4

Reviewed the checkout, stock scanner and hardware integration code on 2026-12-04. Overall coverage is **partial**. Physical devices were not exercised.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 9.01 | Keyboard-style USB scanners identify products using stored barcodes. | [x] | [ ] | Checkout handles scanner input as keyboard text followed by Enter and looks up the exact barcode or SKU. [POS scanner](../src/pages/pos/POSPage.tsx#L467) |
| 9.02 | Camera barcode scanning locates the correct products. | [x] | [ ] | Stock Update uses the browser camera and ZXing to scan and filter products. No camera scanner was found in checkout. [Stock scanner](../src/pages/staff/StockUpdatePage.tsx#L480) |
| 9.03 | Barcode identification works in checkout and supported stock workflows. | [x] | [ ] | Checkout and Stock Update use stored barcodes. The manager product editor also supports keyboard-style scanning. [Stock lookup](../src/pages/staff/StockUpdatePage.tsx#L245), [Manager catalog scanner](../src/components/manager/ProductManager.tsx#L111) |
| 9.04 | Supported receipt printers print accurate receipts, including automatic printing. | [ ] | [ ] | Missing. POS shows an on-screen transaction summary. No receipt printer integration or automatic printing was found. [POS transaction summary](../src/pages/pos/POSPage.tsx#L1237) |
| 9.05 | Supported cash drawers operate through the POS workflow. | [ ] | [ ] | Missing. Cash Drawer records sessions and cash movements. No hardware trigger to open a physical drawer was found. [Cash Drawer](../src/components/pos/CashierSessionGate.tsx#L55) |
| 9.06 | Optional customer-facing displays show the correct transaction information. | [ ] | [ ] | Optional capability. No separate customer display was found. |

## 10. Multi-Terminal Management — PDF page 4

Reviewed cashier sessions, shared checkout and the live database schema on 2026-12-04. Overall coverage is **partial**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 10.01 | Multiple branch terminals share products, prices, customers and inventory. | [x] | [ ] | Registers use the same product and customer tables. Checkout uses stored prices and locks product rows when updating stock. Cross-device behavior remains unverified. [POS data](../src/pages/pos/POSPage.tsx#L340), [Checkout](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L75) |
| 10.02 | Concurrent cashiers process independent sales/payments with separate sessions. | [x] | [ ] | Live checkout associates bills with the terminal and cashier session. The live unique index limits each cashier to one active session. Concurrent device checkout remains unverified. [Session check](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L52) |
| 10.03 | Each terminal tracks its own opening cash and cash movements. | [x] | [ ] | The live drawer functions store opening cash and movements against the session and terminal. Earlier rollback checks covered one drawer lifecycle. [Drawer schema](../supabase/migrations/20261123020000_stage4_5_cashier_sessions.sql#L11) |
| 10.04 | Denomination-based closing counts and reconciliation remain terminal-specific. | [ ] | [ ] | Partial. Drawer closing stores one counted total and a difference per session. Denomination counts are missing, and the management reconciliation function is absent live. [Sessions](../src/pages/management/CashierSessionsPage.tsx#L30) |
| 10.05 | Management can identify devices and review terminal activity. | [x] | [ ] | Device Health and Cashier Sessions show terminal activity, identity and cash results. Monitoring and terminal registration functions are deployed. [Device Health](../src/pages/admin/DeviceHealthPage.tsx#L116) |
| 10.06 | Safe cash, pay-in and combined store totals reconcile across terminals. | [ ] | [ ] | Partial. Store reports summarize shared sales totals. No safe cash or next-day pay-in reconciliation across terminals was found. [Dashboard](../src/pages/Dashboard.tsx#L54) |
| 10.07 | Synchronization safeguards prevent duplicate transactions during retries/reconnection. | [x] | [ ] | Checkout locks and reuses the same operation ID, and the live database has a unique index. Earlier rollback tests verified that retrying a sale did not repeat the stock deduction. Browser reconnection remains unverified. [Checkout retry logic](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L58) |

## 11. Advanced Supplier Management — PDF page 4

Reviewed the purchasing and price-import code and the live database schema on 2026-12-04. Overall coverage is **missing**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 11.01 | Supplier profiles retain business names, contacts, supplied products and purchase history. | [ ] | [ ] | Missing. No supplier profiles or supplier-to-product records were found. The live purchase table has no supplier reference. [Add Purchase](../src/pages/staff/PurchasesPage.tsx#L485) |
| 11.02 | Quotations and negotiated prices can be maintained per supplier. | [ ] | [ ] | Missing. Price Import updates catalog selling prices. No supplier quotation records or negotiated purchase prices were found. [Price Import](../src/pages/admin/PriceImportPage.tsx#L145) |
| 11.03 | Supplier purchase orders, invoices and deliveries are linked and reviewable. | [ ] | [ ] | Missing. The live schema contains basic purchase records with product, quantity and date. No supplier order, invoice or delivery records were found. |
| 11.04 | Supplier summaries/comparisons support purchasing and fulfilment review. | [ ] | [ ] | Missing. No vendor comparison or fulfilment report was found. The purchase export has no supplier field. [Purchase export](../src/components/DataExport.tsx#L363) |

## 13. Automated Notifications — PDF page 4

Reviewed application code, live schema and deployed Edge Functions on 2026-12-04. Overall coverage is **missing**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 13.01 | Administrators can select notification types, recipients and delivery preferences. | [ ] | [ ] | Missing. No operational notification settings screen or recipient configuration was found. |
| 13.02 | Configured channels deliver to intended recipients; record which of WhatsApp, SMS and email are supported. | [ ] | [ ] | Missing. No operational delivery integration for these channels was found. Supabase configuration references SMS and email for authentication. |
| 13.03 | Configurable low-stock and pending-approval alerts trigger correctly. | [ ] | [ ] | Missing. Shelf Stock shows low-stock labels and the manager screen has a pending queue. No automated delivery trigger was found. [Shelf Stock](../src/pages/admin/StockOverviewPage.tsx#L259) |
| 13.04 | Configurable overdue-supplier and unusual-inventory-adjustment alerts trigger correctly. | [ ] | [ ] | Missing. No detection or notification workflow was found for either event. |
| 13.05 | Configurable daily performance summaries are delivered with accurate content. | [ ] | [ ] | Missing. Dashboard offers manual PDF export. No scheduled summary delivery was found in source or deployed functions. [Dashboard export](../src/pages/Dashboard.tsx#L101) |

## 14. Advanced Analytics & Sales Forecasting — PDF page 5

Reviewed sales reports, inventory screens and live database metadata on 2026-12-04. Overall coverage is **partial**, limited to basic historical reporting.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 14.01 | Historical analytics identify fast- and slow-moving products. | [ ] | [ ] | Partial. The manager daily report sorts products by revenue. No historical sales-velocity ranking or fast/slow classification was found. [Daily product ranking](../src/pages/manager/ManagerPage.tsx#L986) |
| 14.02 | Seasonality, category performance and trends reflect historical sales. | [ ] | [ ] | Partial. Dashboard charts daily net sales for a selected date range, and the sales PDF includes category data. No seasonality analysis or dedicated category performance trends were found. [Dashboard](../src/pages/Dashboard.tsx#L54), [Sales PDF](../src/pages/admin/ReportsPage.tsx#L244) |
| 14.03 | Forecasting models produce demand forecasts from available history. | [ ] | [ ] | Missing. No demand forecasting model, screen or database function was found. |
| 14.04 | Suggested reorder quantities support purchase planning and respond to demand changes. | [ ] | [ ] | Missing. Shelf Stock flags low quantities using a fixed threshold. No demand-based reorder quantity is calculated. [Shelf Stock](../src/pages/admin/StockOverviewPage.tsx#L259) |

## 15. Staff Attendance & Shift Management — PDF page 5

Reviewed staff and management screens, source code and live database metadata on 2026-12-04. Overall coverage is **missing**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 15.01 | Staff can clock in/out and retain accurate attendance history. | [ ] | [ ] | Missing. Cashier sessions record drawer open and close times. No attendance clock or dedicated attendance records were found. [Cashier Sessions](../src/pages/management/CashierSessionsPage.tsx#L21) |
| 15.02 | Managers can create/review shift schedules and counter coverage. | [ ] | [ ] | Missing. No shift schedule, roster or counter coverage planner was found. |
| 15.03 | Attendance review identifies late arrivals and calculates hours worked. | [ ] | [ ] | Missing. No lateness checks or hours-worked calculations were found. |
| 15.04 | Attendance and shift summary exports support payroll preparation. | [ ] | [ ] | Missing. No attendance or shift export was found. |

## 18. Supplier Payment & Debt Tracking — PDF page 5

Reviewed purchasing, expense entry and the live database schema on 2026-12-04. Overall coverage is **missing**. Purchases record quantities and dates, and general expenses record a label and amount. Neither workflow links to a supplier invoice or payable balance.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 18.01 | Invoice values, due dates, overdue amounts and outstanding balances are accurate. | [ ] | [ ] | Missing. No supplier invoice values, due dates or payable balances are stored. [Purchase entry](../src/pages/staff/PurchasesPage.tsx#L485) |
| 18.02 | Partial payments retain payment methods and settlement dates. | [ ] | [ ] | Missing. No supplier invoice payment or partial settlement workflow was found. |
| 18.03 | Supplier ledgers reconcile opening balances, purchases, payments and running balances. | [ ] | [ ] | Missing. No supplier ledger or opening and running supplier balances were found. |
| 18.04 | Combined invoice settlements allocate payment correctly across invoices. | [ ] | [ ] | Missing. No process for allocating one payment across supplier invoices was found. |
| 18.05 | Settlement discounts, supplier deposits and commissions record correct balance effects. | [ ] | [ ] | Missing. No supplier balance adjustments for discounts, deposits or commissions were found. |
| 18.06 | Payments retain responsible person and verification status. | [ ] | [ ] | Missing. General expenses record the user who entered them. There is no supplier payment record with a verification status. [Expense entry](../src/pages/admin/OtherExpensePage.tsx#L175) |
| 18.07 | Supplier statements and settlement histories support reconciliation. | [ ] | [ ] | Missing. No supplier statement or settlement history report was found. |

## 20. Automated Daily Sales Reports — PDF page 5

Reviewed Day Closing PDF generation, manager reports and live database metadata on 2026-12-04. Overall coverage is **partial**. Report generation and business-day closing are manual.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 20.01 | Scheduled end-of-day reports run for the correct reporting period. | [ ] | [ ] | Missing. The live business-day close function is called from the manager screen. No report schedule was found. [Manual close](../src/pages/manager/ManagerPage.tsx#L1067) |
| 20.02 | Reports accurately include sales, payment methods, discounts, returns and expenses. | [x] | [ ] | The manually generated Day Closing PDF includes these sections. Totals were not reconciled against live records in this review. [PDF breakdown](../src/lib/pdfUtils.ts#L742) |
| 20.03 | Credit sales and collections match customer/financial records. | [ ] | [ ] | Partial. The PDF includes credit sales and collections. Dashboard export reads collections from income entries labeled Credit without reconciling them against the customer credit ledger. [Report data](../src/lib/dayClosingReportData.ts#L249) |
| 20.04 | Counter cash totals and denomination counts match terminal closing records. | [ ] | [ ] | Missing from the daily report. The PDF aggregates payment totals without a per-terminal drawer or denomination breakdown. [Report data](../src/lib/dayClosingReportData.ts#L220) |
| 20.05 | Safe cash, next-day pay-in, opening/closing balances and reconciliation differences are included accurately. | [ ] | [ ] | Missing from the daily report. Cashier Sessions shows drawer amounts separately. Safe cash and next-day pay-in are unavailable. [Cashier Sessions](../src/pages/management/CashierSessionsPage.tsx#L33) |
| 20.06 | Authorized recipients receive PDF or other supported formats through configured channels such as email or WhatsApp. | [ ] | [ ] | Missing. The report is downloaded in the app. No scheduled delivery or recipient setup was found. [Dashboard export](../src/pages/Dashboard.tsx#L101) |

## 21. Discount & Promotional Pricing Management — PDF page 6

Reviewed POS discounts, sales reports and the live database schema on 2026-12-04. Overall coverage is **partial**. Cashiers can enter a fixed bill discount.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 21.01 | Administrators can configure product-level and bill-level discounts. | [ ] | [ ] | Partial. POS has a manual bill discount. No admin discount rules or per-product offers were found. [POS discount](../src/pages/pos/POSPage.tsx#L1750) |
| 21.02 | Fixed-amount and percentage promotions calculate correctly. | [ ] | [ ] | Partial. Checkout subtracts a fixed currency amount. No percentage promotion calculation was found. [Checkout](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L100) |
| 21.03 | Scheduled campaign dates and applicable items limit promotion eligibility. | [ ] | [ ] | Missing. No campaign schedules or product eligibility rules were found. |
| 21.04 | Approval limits prevent unauthorized discounts. | [ ] | [ ] | Missing. The backend rejects invalid amounts and prevents a discount from consuming the full payable amount. No configurable approval limit or manager approval step was found. [Checkout validation](../supabase/migrations/20261204010000_repair_live_pos_rpcs.sql#L100) |
| 21.05 | Transaction records show applied offers and their financial impact. | [ ] | [ ] | Partial. Transactions store the discount amount and reports summarize discount totals. No named offer or campaign is linked to the transaction. [Report totals](../src/lib/dayClosingReportData.ts#L276) |

## 23. Profit & Loss Reporting — PDF page 6

Reviewed Store Reports, Day Closing, and the live database schema on 2026-12-04. Overall coverage is **missing**. Existing sales and cash reports cover some of the inputs for a profit and loss report.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 23.01 | Reports combine revenue, purchase costs, cost of goods sold, operating expenses and other income. | [ ] | [ ] | Missing. Existing reports show sales, income and expenses. The live purchase and product tables lack cost fields, and no cost-of-goods-sold calculation was found. [Day Closing totals](../src/lib/dayClosingReportData.ts#L249) |
| 23.02 | Gross profit, margin and period net profit reconcile to available accounting records. | [ ] | [ ] | Missing. The daily report calculates receipts after expenses without accounting for inventory costs. No gross profit, margin or period net profit calculation was found. [Manager cash totals](../src/pages/manager/ManagerPage.tsx#L1043) |
| 23.03 | Product, category and store-level profitability views are available and accurate. | [ ] | [ ] | Missing. Product and category sales information is available, with no corresponding profitability views. [Sales PDF](../src/pages/admin/ReportsPage.tsx#L244) |

## 24. Automated Data Backup & Recovery — PDF page 6

Reviewed the deployment runbook, application code and live project backup metadata on 2026-12-04. Overall coverage is **partial**, with manual procedures documented. The live Supabase backup API listed zero backups and reported point-in-time recovery disabled.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 24.01 | Scheduled backups run and use secure storage. | [ ] | [ ] | No app backup job was found. The live backup API listed zero backups, so scheduled execution and backup storage could not be confirmed. |
| 24.02 | Administrators can review backup history and monitor failures. | [ ] | [ ] | Partial. Supabase exposes backup history through its management API. No app backup history or failure monitoring was found. |
| 24.03 | Configured retention periods are applied. | [ ] | [ ] | No app backup retention configuration was found. Live retention could not be confirmed from the backup metadata. |
| 24.04 | A documented, controlled recovery process restores lost/corrupted records in an isolated test environment. | [ ] | [ ] | Partial. The runbook documents manual dumps and directs operators to restore into a separate recovery project. No completed restore drill was found. [Deployment runbook](ADMIN_SECURITY_DEPLOYMENT.md#recovery) |
| 24.05 | Restored sales, inventory, payments and audit records remain consistent. | [ ] | [ ] | Unverified. The runbook calls for reconciliation before deciding whether to restore production. No restore results covering all four record types were found. [Deployment runbook](ADMIN_SECURITY_DEPLOYMENT.md#recovery) |

## 25. VAT & SSCL Management and Enhanced Admin View — PDF page 6

Reviewed the admin screens, transaction correction code and live database schema on 2026-12-04. Overall coverage is **missing** for tax management.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 25.01 | Tax workspace is restricted to authorized administrators. | [ ] | [ ] | Missing. No VAT or SSCL admin workspace was found. |
| 25.02 | Taxable and exempt products receive the correct treatment in invoice breakdowns. | [ ] | [ ] | Missing. No product tax classification or invoice tax fields were found in the live schema. |
| 25.03 | Input/output VAT registers and monthly summaries match transaction records. | [ ] | [ ] | Missing. No input/output VAT registers or monthly VAT summaries were found. |
| 25.04 | Carry-forward balances and net VAT payable calculate correctly. | [ ] | [ ] | Missing. No VAT carry-forward balance or net payable calculation was found. |
| 25.05 | SSCL calculations and summaries use configurable applicable tax rules. | [ ] | [ ] | Missing. No SSCL configuration, calculations or summaries were found. |
| 25.06 | Tax registers and filing reports can be exported accurately. | [ ] | [ ] | Missing. Existing exports cover sales and operations. No tax register or filing export was found. |
| 25.07 | Authorized returns, credit notes and corrections preserve originals and traceable adjustment history. | [ ] | [ ] | Partial outside tax. POS records returns, and the repository has a linked reversal screen and migration. Its backend is missing live, and no tax credit notes or tax adjustment history were found. [Transaction Corrections](../src/pages/management/TransactionCorrectionsPage.tsx#L52) |

## 26. Employee Salary, Advance & Loan Management — PDF page 7

Reviewed staff and finance screens, source code and live database metadata on 2026-12-04. Overall coverage is **missing**.

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 26.01 | Employee salary records retain monthly salary amounts. | [ ] | [ ] | Missing. No employee salary screen or salary records were found. |
| 26.02 | Daily advances, employee loans, repayment schedules and deductions are recorded correctly. | [ ] | [ ] | Missing. No employee advance, loan, repayment schedule or deduction workflow was found. |
| 26.03 | Opening/outstanding balances and carried-forward amounts reconcile between periods. | [ ] | [ ] | Missing. No employee balance records or carry-forward process were found. |
| 26.04 | End-of-month salary payable reflects applicable advances, loan repayments and deductions. | [ ] | [ ] | Missing. No monthly payroll calculation was found. |
| 26.05 | Salary payment history, employee ledgers and monthly payroll reports are accurate. | [ ] | [ ] | Missing. No payroll reports, payment history or employee salary ledgers were found. |
| 26.06 | Attendance and finance integrations keep salary expenses, advances and repayments traceable. | [ ] | [ ] | Missing. Manager expenses offer a Labour Charge label without an employee or payroll link. Attendance is also missing. [Expense choices](../src/components/manager/OtherExpenseManager.tsx#L29) |
| 26.07 | Payroll data and actions are restricted to authorized users. | [ ] | [ ] | Missing. No payroll workspace or payroll-specific permissions were found. |

## Centralized business registers — PDF page 7

These are cross-feature acceptance checks, not six additional numbered features. Each register must be generated from application transactions without separate manual Excel entry.

| ID | Register / expected content | Related features | Built | Works | Evidence / result |
|---|---|---|---|---|---|
| R.01 | VAT & SSCL: input/output VAT, tax balances and levy summaries. | 25 | [ ] | [ ] | Missing. No tax registers or levy summaries were found. |
| R.02 | Expense: categorized expenses, ledgers and period summaries. | 6, 23 | [ ] | [ ] | Partial. Labeled expenses feed date-range reports. No accounting ledger or configurable category register was found. |
| R.03 | Salary: salary, advances, loan deductions and outstanding balances. | 15, 26 | [ ] | [ ] | Missing. No payroll or salary register was found. |
| R.04 | Daily cash: counter cash, safe cash, pay-in and daily reconciliation. | 6, 10, 20 | [ ] | [ ] | Partial. Drawer sessions and manual Day Closing reports exist. No combined register with safe cash, pay-in and terminal reconciliation was found. |
| R.05 | Supplier invoice: invoice details, tax amounts and monthly totals. | 4, 11, 25 | [ ] | [ ] | Missing. Purchase exports cover dated quantities. No supplier invoices or tax totals are stored. |
| R.06 | Invoice payment: settlements, payment verification and running balances. | 18 | [ ] | [ ] | Missing. No supplier payment register, verification history or running balances were found. |

## Detailed verification record template

Use one record per checklist ID when evidence does not fit in its table cell.

```text
Checklist ID:
Implementation status: Unverified / Implemented / Partial / Missing
Functional result: Not run / Passed / Failed / Blocked / Not applicable (reason)
Code / database / integration references:
Environment, version and test date:
Role, prerequisites and test data:
Steps:
Expected result:
Actual result:
Evidence (test output, screenshot or record IDs):
Defect / blocker / follow-up:
```
