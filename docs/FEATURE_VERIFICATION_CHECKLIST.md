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
Overall status: **Not assessed**

## 1. POS & Sales Management — PDF page 2

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 1.01 | Cashier can find products by lookup and barcode scanning and control cart contents and quantities. | [ ] | [ ] | |
| 1.02 | Cash payments complete correctly with accurate totals and change. | [ ] | [ ] | |
| 1.03 | Card payments complete and are recorded under the correct payment method. | [ ] | [ ] | |
| 1.04 | Split payments reconcile to the bill total. | [ ] | [ ] | |
| 1.05 | Credit payments create the correct customer balance and transaction records. | [ ] | [ ] | |
| 1.06 | Bills can be held and resumed without losing contents or duplicating sales. | [ ] | [ ] | |
| 1.07 | Cashiers can apply permitted discounts; restricted discounts require approval. | [ ] | [ ] | |
| 1.08 | Returns update sale, payment and inventory records correctly. | [ ] | [ ] | |
| 1.09 | Exchanges correctly account for replacement items, stock and price differences. | [ ] | [ ] | |
| 1.10 | Empty-bottle purchases record quantities and payment effects correctly. | [ ] | [ ] | |
| 1.11 | Cancellations apply the correct reversal and require manager approval where configured. | [ ] | [ ] | |
| 1.12 | Sensitive POS actions enforce manager approval. | [ ] | [ ] | |
| 1.13 | Transactions work during temporary connection loss and synchronize correctly after reconnection. | [ ] | [ ] | |

## 2. Product Management — PDF page 2

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 2.01 | Administrators can add and update names, categories, SKUs, barcodes, prices and images. | [ ] | [ ] | |
| 2.02 | Active/inactive product status is saved and respected by selling workflows. | [ ] | [ ] | |
| 2.03 | Product organization supports cashier search and consistent selling prices. | [ ] | [ ] | |
| 2.04 | Structured Excel imports update prices in bulk with correct product matching and input validation. | [ ] | [ ] | |

## 3. Inventory Management — PDF page 2

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 3.01 | Available quantities and stock movement history reflect store operations. | [ ] | [ ] | |
| 3.02 | Purchases and goods receiving increase stock appropriately without double counting. | [ ] | [ ] | |
| 3.03 | Sales, returns and exchanges apply the correct stock changes. | [ ] | [ ] | |
| 3.04 | Damages and authorized adjustments update stock with traceable movement records. | [ ] | [ ] | |
| 3.05 | Physical counts support discrepancy review and investigation. | [ ] | [ ] | |
| 3.06 | Low-stock visibility identifies products requiring attention. | [ ] | [ ] | |

## 4. Purchasing & Invoice Management — PDF page 2

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 4.01 | Purchase orders support supplier selection, products, quantities and purchase costs. | [ ] | [ ] | |
| 4.02 | Goods receiving links purchasing records to stock movements. | [ ] | [ ] | |
| 4.03 | Supplier invoices store book number, invoice number, date and supplier. | [ ] | [ ] | |
| 4.04 | Invoice lines record products, quantities, pre-VAT values, applicable VAT and accurate totals. | [ ] | [ ] | |
| 4.05 | Invoice payment status reflects settlements. | [ ] | [ ] | |
| 4.06 | Monthly invoice registers and subtotals match source invoices. | [ ] | [ ] | |
| 4.07 | Replenishment, stock movements and purchasing expenditure link without duplicate entry. | [ ] | [ ] | |

## 5. Customer & Credit Management — PDF page 3

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 5.01 | Customer profiles store contact details and show purchase history. | [ ] | [ ] | |
| 5.02 | Credit limits and outstanding balances are maintained correctly. | [ ] | [ ] | |
| 5.03 | Full and partial credit sales update the correct customer account. | [ ] | [ ] | |
| 5.04 | Repayments reduce balances and appear in account activity. | [ ] | [ ] | |
| 5.05 | Authorized staff can review amounts due and unsettled balances. | [ ] | [ ] | |

## 6. Financial, Expense & Daily Cash Management — PDF page 3

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 6.01 | Cash/card collections, credit repayments and other income are recorded correctly. | [ ] | [ ] | |
| 6.02 | Expenses and payment adjustments record the correct financial effects. | [ ] | [ ] | |
| 6.03 | Expense categories are configurable; cash and non-cash entries are distinguished. | [ ] | [ ] | |
| 6.04 | Debit/credit ledgers and monthly/annual summaries reconcile to transactions. | [ ] | [ ] | |
| 6.05 | Denomination and coin counts produce accurate automatic cash totals. | [ ] | [ ] | |
| 6.06 | Opening and closing balances flow correctly through daily reconciliation. | [ ] | [ ] | |
| 6.07 | Safe cash and next-day pay-in are recorded and reconciled. | [ ] | [ ] | |
| 6.08 | Expected versus actual cash differences are calculated correctly. | [ ] | [ ] | |
| 6.09 | Purchase costs and supplier payments link to financial records. | [ ] | [ ] | |

## 7. Dashboard & Reports — PDF page 3

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 7.01 | Management dashboards show transactions, payment methods and sales trends. | [ ] | [ ] | |
| 7.02 | Best-selling products, stock movements, damages and credit activity match underlying records. | [ ] | [ ] | |
| 7.03 | Date filters consistently limit dashboard and report results. | [ ] | [ ] | |
| 7.04 | Downloadable PDF and spreadsheet reports contain accurate, readable results. | [ ] | [ ] | |

## 8. Administration & Security — PDF page 3

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 8.01 | Staff, manager, admin and super-admin roles enforce their intended access. | [ ] | [ ] | |
| 8.02 | PIN sign-in works for eligible accounts and rejects invalid attempts. | [ ] | [ ] | |
| 8.03 | Protected screens and permission checks prevent unauthorized operations, including direct requests. | [ ] | [ ] | |
| 8.04 | Account activation status controls access. | [ ] | [ ] | |
| 8.05 | Approval controls and rate limiting are enforced. | [ ] | [ ] | |
| 8.06 | Audit history identifies sensitive actions and responsible users. | [ ] | [ ] | |
| 8.07 | Administrative settings and device oversight are available to authorized users. | [ ] | [ ] | |

## 9. Barcode & Hardware Integration — PDF page 4

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 9.01 | Keyboard-style USB scanners identify products using stored barcodes. | [ ] | [ ] | |
| 9.02 | Camera barcode scanning locates the correct products. | [ ] | [ ] | |
| 9.03 | Barcode identification works in checkout and supported stock workflows. | [ ] | [ ] | |
| 9.04 | Supported receipt printers print accurate receipts, including automatic printing. | [ ] | [ ] | |
| 9.05 | Supported cash drawers operate through the POS workflow. | [ ] | [ ] | |
| 9.06 | Optional customer-facing displays show the correct transaction information. | [ ] | [ ] | |

## 10. Multi-Terminal Management — PDF page 4

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 10.01 | Multiple branch terminals share products, prices, customers and inventory. | [ ] | [ ] | |
| 10.02 | Concurrent cashiers process independent sales/payments with separate sessions. | [ ] | [ ] | |
| 10.03 | Each terminal tracks its own opening cash and cash movements. | [ ] | [ ] | |
| 10.04 | Denomination-based closing counts and reconciliation remain terminal-specific. | [ ] | [ ] | |
| 10.05 | Management can identify devices and review terminal activity. | [ ] | [ ] | |
| 10.06 | Safe cash, pay-in and combined store totals reconcile across terminals. | [ ] | [ ] | |
| 10.07 | Synchronization safeguards prevent duplicate transactions during retries/reconnection. | [ ] | [ ] | |

## 11. Advanced Supplier Management — PDF page 4

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 11.01 | Supplier profiles retain business names, contacts, supplied products and purchase history. | [ ] | [ ] | |
| 11.02 | Quotations and negotiated prices can be maintained per supplier. | [ ] | [ ] | |
| 11.03 | Supplier purchase orders, invoices and deliveries are linked and reviewable. | [ ] | [ ] | |
| 11.04 | Supplier summaries/comparisons support purchasing and fulfilment review. | [ ] | [ ] | |

## 13. Automated Notifications — PDF page 4

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 13.01 | Administrators can select notification types, recipients and delivery preferences. | [ ] | [ ] | |
| 13.02 | Configured channels deliver to intended recipients; record which of WhatsApp, SMS and email are supported. | [ ] | [ ] | |
| 13.03 | Configurable low-stock and pending-approval alerts trigger correctly. | [ ] | [ ] | |
| 13.04 | Configurable overdue-supplier and unusual-inventory-adjustment alerts trigger correctly. | [ ] | [ ] | |
| 13.05 | Configurable daily performance summaries are delivered with accurate content. | [ ] | [ ] | |

## 14. Advanced Analytics & Sales Forecasting — PDF page 5

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 14.01 | Historical analytics identify fast- and slow-moving products. | [ ] | [ ] | |
| 14.02 | Seasonality, category performance and trends reflect historical sales. | [ ] | [ ] | |
| 14.03 | Forecasting models produce demand forecasts from available history. | [ ] | [ ] | |
| 14.04 | Suggested reorder quantities support purchase planning and respond to demand changes. | [ ] | [ ] | |

## 15. Staff Attendance & Shift Management — PDF page 5

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 15.01 | Staff can clock in/out and retain accurate attendance history. | [ ] | [ ] | |
| 15.02 | Managers can create/review shift schedules and counter coverage. | [ ] | [ ] | |
| 15.03 | Attendance review identifies late arrivals and calculates hours worked. | [ ] | [ ] | |
| 15.04 | Attendance and shift summary exports support payroll preparation. | [ ] | [ ] | |

## 18. Supplier Payment & Debt Tracking — PDF page 5

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 18.01 | Invoice values, due dates, overdue amounts and outstanding balances are accurate. | [ ] | [ ] | |
| 18.02 | Partial payments retain payment methods and settlement dates. | [ ] | [ ] | |
| 18.03 | Supplier ledgers reconcile opening balances, purchases, payments and running balances. | [ ] | [ ] | |
| 18.04 | Combined invoice settlements allocate payment correctly across invoices. | [ ] | [ ] | |
| 18.05 | Settlement discounts, supplier deposits and commissions record correct balance effects. | [ ] | [ ] | |
| 18.06 | Payments retain responsible person and verification status. | [ ] | [ ] | |
| 18.07 | Supplier statements and settlement histories support reconciliation. | [ ] | [ ] | |

## 20. Automated Daily Sales Reports — PDF page 5

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 20.01 | Scheduled end-of-day reports run for the correct reporting period. | [ ] | [ ] | |
| 20.02 | Reports accurately include sales, payment methods, discounts, returns and expenses. | [ ] | [ ] | |
| 20.03 | Credit sales and collections match customer/financial records. | [ ] | [ ] | |
| 20.04 | Counter cash totals and denomination counts match terminal closing records. | [ ] | [ ] | |
| 20.05 | Safe cash, next-day pay-in, opening/closing balances and reconciliation differences are included accurately. | [ ] | [ ] | |
| 20.06 | Authorized recipients receive PDF or other supported formats through configured channels such as email or WhatsApp. | [ ] | [ ] | |

## 21. Discount & Promotional Pricing Management — PDF page 6

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 21.01 | Administrators can configure product-level and bill-level discounts. | [ ] | [ ] | |
| 21.02 | Fixed-amount and percentage promotions calculate correctly. | [ ] | [ ] | |
| 21.03 | Scheduled campaign dates and applicable items limit promotion eligibility. | [ ] | [ ] | |
| 21.04 | Approval limits prevent unauthorized discounts. | [ ] | [ ] | |
| 21.05 | Transaction records show applied offers and their financial impact. | [ ] | [ ] | |

## 23. Profit & Loss Reporting — PDF page 6

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 23.01 | Reports combine revenue, purchase costs, cost of goods sold, operating expenses and other income. | [ ] | [ ] | |
| 23.02 | Gross profit, margin and period net profit reconcile to available accounting records. | [ ] | [ ] | |
| 23.03 | Product, category and store-level profitability views are available and accurate. | [ ] | [ ] | |

## 24. Automated Data Backup & Recovery — PDF page 6

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 24.01 | Scheduled backups run and use secure storage. | [ ] | [ ] | |
| 24.02 | Administrators can review backup history and monitor failures. | [ ] | [ ] | |
| 24.03 | Configured retention periods are applied. | [ ] | [ ] | |
| 24.04 | A documented, controlled recovery process restores lost/corrupted records in an isolated test environment. | [ ] | [ ] | |
| 24.05 | Restored sales, inventory, payments and audit records remain consistent. | [ ] | [ ] | |

## 25. VAT & SSCL Management and Enhanced Admin View — PDF page 6

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 25.01 | Tax workspace is restricted to authorized administrators. | [ ] | [ ] | |
| 25.02 | Taxable and exempt products receive the correct treatment in invoice breakdowns. | [ ] | [ ] | |
| 25.03 | Input/output VAT registers and monthly summaries match transaction records. | [ ] | [ ] | |
| 25.04 | Carry-forward balances and net VAT payable calculate correctly. | [ ] | [ ] | |
| 25.05 | SSCL calculations and summaries use configurable applicable tax rules. | [ ] | [ ] | |
| 25.06 | Tax registers and filing reports can be exported accurately. | [ ] | [ ] | |
| 25.07 | Authorized returns, credit notes and corrections preserve originals and traceable adjustment history. | [ ] | [ ] | |

## 26. Employee Salary, Advance & Loan Management — PDF page 7

| ID | Check / expected behavior | Built | Works | Evidence / result |
|---|---|---|---|---|
| 26.01 | Employee salary records retain monthly salary amounts. | [ ] | [ ] | |
| 26.02 | Daily advances, employee loans, repayment schedules and deductions are recorded correctly. | [ ] | [ ] | |
| 26.03 | Opening/outstanding balances and carried-forward amounts reconcile between periods. | [ ] | [ ] | |
| 26.04 | End-of-month salary payable reflects applicable advances, loan repayments and deductions. | [ ] | [ ] | |
| 26.05 | Salary payment history, employee ledgers and monthly payroll reports are accurate. | [ ] | [ ] | |
| 26.06 | Attendance and finance integrations keep salary expenses, advances and repayments traceable. | [ ] | [ ] | |
| 26.07 | Payroll data and actions are restricted to authorized users. | [ ] | [ ] | |

## Centralized business registers — PDF page 7

These are cross-feature acceptance checks, not six additional numbered features. Each register must be generated from application transactions without separate manual Excel entry.

| ID | Register / expected content | Related features | Built | Works | Evidence / result |
|---|---|---|---|---|---|
| R.01 | VAT & SSCL: input/output VAT, tax balances and levy summaries. | 25 | [ ] | [ ] | |
| R.02 | Expense: categorized expenses, ledgers and period summaries. | 6, 23 | [ ] | [ ] | |
| R.03 | Salary: salary, advances, loan deductions and outstanding balances. | 15, 26 | [ ] | [ ] | |
| R.04 | Daily cash: counter cash, safe cash, pay-in and daily reconciliation. | 6, 10, 20 | [ ] | [ ] | |
| R.05 | Supplier invoice: invoice details, tax amounts and monthly totals. | 4, 11, 25 | [ ] | [ ] | |
| R.06 | Invoice payment: settlements, payment verification and running balances. | 18 | [ ] | [ ] | |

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
