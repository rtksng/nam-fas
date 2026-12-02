# Business lifecycles

Order status, payment status and shipment status are **independent** fields. They influence each
other only through the explicit rules below. Every rule is enforced in the service layer inside a
database transaction and, where practical, by database constraints.

## 1. Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING: create
  PENDING --> CONFIRMED: confirm (reserve stock)
  PENDING --> AWAITING_PAYMENT: website, paid online (reserve stock)
  PENDING --> CANCELLED: cancel
  AWAITING_PAYMENT --> CONFIRMED: paid (Razorpay)
  AWAITING_PAYMENT --> CANCELLED: not paid in time, or cancelled (release stock)
  CONFIRMED --> PACKED: pack
  CONFIRMED --> SHIPPED: hand over to courier (deduct stock)
  CONFIRMED --> DELIVERED: hand over in person (deduct stock)
  CONFIRMED --> CANCELLED: cancel (release stock)
  PACKED --> SHIPPED: hand over to courier (deduct stock)
  PACKED --> DELIVERED: hand over in person (deduct stock)
  PACKED --> CANCELLED: cancel (release stock)
  SHIPPED --> DELIVERED: delivered
  SHIPPED --> RETURNED: RTO received & inspected
  DELIVERED --> RETURNED: all items returned & inspected
  CANCELLED --> [*]
  RETURNED --> [*]
```

| From → To | Preconditions | Side effects (same transaction) |
| --- | --- | --- |
| PENDING → CONFIRMED | Every line is still sellable (product ACTIVE or INACTIVE — not DRAFT/ARCHIVED — and variant ACTIVE); available stock ≥ quantity for every line | Lock inventory rows (sorted by variant id), `ORDER_RESERVATION` movement per line (`reserved += q`, `available −= q`), `confirmedAt` |
| PENDING → AWAITING_PAYMENT | A website order paid online (never from the admin) | The same reservation as confirming, `paymentDueAt` = now + the unpaid-hold shop rule. No email |
| AWAITING_PAYMENT → CONFIRMED | Only the customer's payment, read from Razorpay (never a manual change) | `confirmedAt`; the stock stays reserved, and a paid order is never refused because a product went off sale meanwhile. "Order confirmed" and "payment received" emails |
| CONFIRMED → PACKED | A website COD order: the owner checked the phone (also a database check) | `packedAt` |
| CONFIRMED/PACKED → SHIPPED | A website COD order: the phone was checked | `ORDER_SHIPMENT` per line (`physical −= q`, `reserved −= q`), `shippedAt` |
| CONFIRMED/PACKED → DELIVERED | Order has no active courier shipment (in-person handover) | Same stock deduction as SHIPPED, then `deliveredAt`; history records both steps |
| SHIPPED → DELIVERED | — | `deliveredAt` (COD collection is recorded by the shipping module) |
| PENDING/AWAITING_PAYMENT/CONFIRMED/PACKED → CANCELLED | Reason required; no active (non-cancelled) shipment | Release reservations if they exist (`RESERVATION_RELEASE`), `cancelledAt`, `cancellationReason`; an issued invoice is cancelled with the order (since 30 Nov 2026; audited). Payments are untouched — refunds are recorded explicitly (except a website order paid after it was cancelled: refunded automatically, see §3). An unpaid website order that ran out of time is cancelled by the admin app's worker without an email, and `paymentExpiredAt` is set |
| SHIPPED/DELIVERED → RETURNED | Only via returns: when received quantities cover every ordered unit | `returnedAt` |

- Every transition writes an `order_status_history` row (`from`, `to`, note, admin id or `NULL` for system).
- **A website customer may cancel** (storefront step 7) a website order that is still unpaid, or
  confirmed with no shipment: the admin app cancels it from their request, and every Razorpay payment is
  refunded in full by itself (§3). An invoice already issued is cancelled with the order; the owner's
  email names it.
- **Automatic invoices** (a shop rule): a paid online order once paid, a COD order once delivered,
  issued by the admin app's worker; an order that ever had an invoice is left alone.
- **Website orders** (storefront step 6) are placed by the admin app from the shop app's order requests,
  with the customer as the audit actor. Cash on delivery: created and confirmed at once (stock reserved,
  "order confirmed" email) and marked for a **phone check**: the website does not verify phone numbers
  yet, so the owner calls the customer, presses "Phone checked" on the order page, and only then can the
  order be packed or handed to a courier. Paid online: AWAITING_PAYMENT until paid or until
  `paymentDueAt`. Both kinds of unpaid website order (awaiting, or expired) are left out of the orders
  list and the dashboard until their status is chosen.
- `SHIPPED` is entered automatically (idempotently) when the active shipment first reaches any
  post-handover status (PICKED_UP, IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED, DELIVERY_FAILED, RTO_*),
  and `DELIVERED` when it reaches DELIVERED — whichever arrives first (out-of-order safe).
- **Editing:** PENDING — everything (items, quantities, discounts, shipping charge, COD fee,
  addresses, notes, source, payment mode); totals recalculated on the server. CONFIRMED/PACKED —
  shipping/billing address, customer notes, internal notes only. SHIPPED and later — internal notes
  only. An edit may never make `amountPaid > grandTotal`. Switching a pending order to COD adds the
  shop rules' COD fee (unless a fee is given); switching it to prepaid clears the fee. An edit keeps
  the stored shipping charge unless a new one is given.
- **Snapshots:** order items copy product name, variant name, SKU, HSN, MRP, unit price, discount,
  final price, cost and tax at creation; the order copies customer name/phone/email and addresses.
  Later product/customer edits never change existing orders.

### Totals (server-side, integer paise)
1. Per line: resolve variant pricing (`variant.sellingPrice ?? product.sellingPrice`, product discount,
   `variant.costPrice ?? product.costPrice`); `lineSubtotal = unitFinalPrice × qty`.
2. `itemsSubtotal = Σ lineSubtotal`.
3. Order discount: NONE / PERCENTAGE (more than 0% and less than 100%: `round(itemsSubtotal × bps / 10000)`)
   / FIXED (paise, more than 0 and **less than** `itemsSubtotal`). Allocated across lines with the
   largest-remainder method → `orderDiscountShare`.
4. `lineTotal = lineSubtotal − orderDiscountShare`.
5. If GST applies (business registered at order time) and rate > 0:
   `taxAmount = round(lineTotal × r / (10000 + r))`, `taxableValue = lineTotal − taxAmount`.
6. `grandTotal = itemsSubtotal − orderDiscountAmount + shippingCharge + codFee`; `taxTotal = Σ taxAmount`;
   `totalCost = Σ unitCost × qty`. GST is worked out on the goods only: the shipping charge and the COD
   fee carry none in the current design.

### Shop rules (Settings → Shop rules)
The shipping charge and the COD fee come from the shop rules (`src/modules/settings/shop-rules.ts`,
read on the server with `getShopRules()`), as defaults the admin can change on each order:
- **Shipping charge:** the usual charge, or free when the goods (items after product and order
  discounts, before shipping and the fee) come to at least the free-shipping amount (default ₹3,000;
  none = never free). Applied when an order is created without a charge. The order form shows it and
  keeps it in step with the items until the admin types a charge of their own.
- **COD fee:** added to every COD order as its own line (default ₹39, ₹0–₹500 per order; 0 waives it).
  Only COD orders can have one (database check).
- **Cash on delivery available:** when switched off, new orders, and orders switched to COD, are
  refused (400 on `paymentMode`). A COD order already placed can stay COD.
- Each order stores the charge and fee it was placed with: changing a rule never alters earlier
  orders or their invoices.
- The other rules (COD limit and open COD orders per customer, unpaid-order hold time and limit,
  "Only a few left", return window, automatic invoices) are for the shop website and are not used yet.

## 2. Inventory lifecycle

Per variant: **physical** (sellable on hand, includes reserved), **reserved**, **available =
physical − reserved** (stored, CHECK-enforced), **damaged** (on hand, never sellable).

```mermaid
flowchart LR
  OPEN[Opening stock / replenishment] -->|physical +q| AV[Available]
  AV -->|confirm order: reserved +q| RES[Reserved]
  RES -->|cancel unshipped: reserved −q| AV
  RES -->|handover to courier: physical −q, reserved −q| OUT[Shipped out]
  OUT -->|return received - good: physical +q| AV
  OUT -->|return received - damaged: damaged +q| DMG[Damaged]
  AV -->|mark damaged: physical −q, damaged +q| DMG
  DMG -->|write off: damaged −q| GONE[Disposed]
```

| Movement type | physical | reserved | damaged | Triggered by |
| --- | --- | --- | --- | --- |
| OPENING_STOCK | +q | | | product/variant creation with initial stock |
| REPLENISHMENT | +q | | | admin restock |
| ORDER_RESERVATION | | +q | | order confirmed |
| RESERVATION_RELEASE | | −q | | confirmed/packed order cancelled |
| ORDER_SHIPMENT | −q | −q | | parcel handed to courier / customer |
| CUSTOMER_RETURN | +good | | +damaged | customer return received & inspected |
| RETURN_TO_ORIGIN | +good | | +damaged | RTO parcel received & inspected |
| DAMAGED | −q | | +q | admin marks sellable stock damaged |
| MANUAL_ADJUSTMENT | ±q | | or −q (write-off) | admin correction (reason required) |
| RECONCILIATION | counted − physical | | | physical count (count must be ≥ reserved) |

Rules
- Every change locks the inventory row(s) with `SELECT … FOR UPDATE` (multiple rows in variant-id
  order to avoid deadlocks), validates, updates and inserts exactly one immutable movement with
  before/after balances of all three buckets. CHECK constraints make negative stock and
  `reserved > physical` impossible even if application code is wrong.
- System movements carry a deterministic `reference_key` (UNIQUE), e.g.
  `order-item:<id>:reserve`, `order-item:<id>:release`, `order-item:<id>:ship`,
  `return-item:<id>:receive` — re-processing the same event is a no-op, never a second deduction.
- Creating an AWB/label never touches stock. Returned items affect stock only when the return is
  marked **received** after inspection. Movements cannot be updated or deleted (trigger).
- Low stock: `available ≤ (variant threshold ?? settings default)` and `available > 0`;
  out of stock: `available = 0`. Valuation: `Σ physical × effective cost price`.

## 3. Payment lifecycle

```mermaid
stateDiagram-v2
  [*] --> UNPAID
  UNPAID --> PARTIALLY_PAID: payment < total
  UNPAID --> PAID: payment = total
  UNPAID --> FAILED: only failed attempts
  FAILED --> PARTIALLY_PAID
  FAILED --> PAID
  PARTIALLY_PAID --> PAID
  PAID --> PARTIALLY_REFUNDED: refund < net paid
  PARTIALLY_PAID --> PARTIALLY_REFUNDED
  PARTIALLY_REFUNDED --> REFUNDED: net paid reaches 0
  PAID --> REFUNDED: full refund
```

Derived from records (never set by hand) whenever a payment, refund or void is written:

```
paid      = Σ amount of SUCCEEDED payments
refunded  = Σ refunds
net       = paid − refunded
status    = refunded > 0 ? (net ≤ 0 ? REFUNDED : PARTIALLY_REFUNDED)
          : paid ≥ grandTotal && paid > 0 ? PAID
          : paid > 0 ? PARTIALLY_PAID
          : any FAILED attempt ? FAILED : UNPAID
balanceDue = max(0, grandTotal − paid)       (0 for cancelled orders)
```

Rules
- Amounts must be positive integers; a SUCCEEDED payment may not exceed `balanceDue` (no
  overpayment; DB CHECK `amount_paid ≤ grand_total`). Payments are not accepted on CANCELLED or
  RETURNED orders; refunds are.
- `(method, transaction_reference)` is unique ⇒ the same UTR/reference cannot be recorded twice.
- A refund belongs to one payment and may not exceed that payment's amount minus its earlier refunds.
- Payments are never deleted. A mistaken SUCCEEDED payment without refunds can be **voided** (with a
  reason); voided and failed records stay visible but do not count.
- **COD:** the shipment's `codAmount` is the order's balance due at booking time (it includes the COD
  fee, which is part of the grand total). When a COD
  shipment is delivered, a `COD` payment (reference = AWB) and a `cod_settlements` row (PENDING) are
  created. Courier remittance is recorded separately (`settledAmount`, `deductionAmount`, reference,
  date) → PARTIALLY_SETTLED / SETTLED. Pending settlement = collected − settled − deductions. A
  delivered COD order is never treated as cash received by the business.

### Online payments (Razorpay)

Set-up: [operations.md](operations.md#online-payments-razorpay). Code: `src/lib/payments/razorpay.ts`
(the API, plain `fetch`) and `src/modules/razorpay/`.

**Website checkout** (storefront step 6; `src/modules/checkout`), for a website order paid online:

1. The admin app makes one **Razorpay order** for exactly what the order owes, with the order number as
   its receipt and the order's id as a note (`orders.gateway_order_id`). A lost answer is recovered by
   looking for the receipt; without any answer the customer starts the payment again (`/pay`).
2. The customer pays in **Razorpay Checkout** (UPI, card, netbanking or wallet) with that order id.
3. **Confirming**: whichever comes first, the website's verify call (Checkout's ids and signature, for
   the stored Razorpay order, never one the browser sent) or the `order.paid` webhook is stored as a
   webhook event. The admin app's worker checks a verify call's signature with the key secret (the shop
   app has none; a wrong or missing one is ignored without asking Razorpay anything), then reads the
   Razorpay order's payments from Razorpay's API. Each captured payment is recorded once (method `RAZORPAY`, reference = the
   payment id, with the Razorpay order id, method, fee and GST), and the order goes from
   AWAITING_PAYMENT to CONFIRMED. A payment that is only authorized is waited for (tried again; the
   expiry check gives it 15 more minutes).
4. **Not paid in time** (`paymentDueAt`): every minute the worker asks Razorpay first (a payment that just
   came in confirms the order instead; while Razorpay cannot be asked, the order is kept up to 2 hours),
   then cancels it without an email and releases the stock.
5. **Paid after it was cancelled** (a Checkout window left open): the payment is recorded and refunded
   in full automatically (a Razorpay refund without an admin, as below); the customer gets the refund
   email and the owner an alert. The daily reconciliation also settles a checkout payment a lost webhook
   missed.

**Payment links** (`payment_links`), for prepaid orders that owe something:

```mermaid
stateDiagram-v2
  [*] --> CREATING: saved, then Razorpay is asked
  CREATING --> ACTIVE: Razorpay made it (or it is found by its reference)
  CREATING --> FAILED: Razorpay refused (reason kept)
  ACTIVE --> PAID: the customer paid (payment recorded)
  ACTIVE --> EXPIRED: after 7 days
  ACTIVE --> CANCELLED: cancelled at Razorpay
  EXPIRED --> PAID: paid just before expiry
```

- One link per order is **open** at a time (CREATING, or ACTIVE and not past its expiry): the database
  keeps `open_order_id` unique. The link asks for the whole balance due; Razorpay's `reference_id` is
  the order number plus a counter (`ORD-2026-00012-L1`), which Razorpay never accepts twice.
- **Making one** saves it as CREATING first (under the order lock), then asks Razorpay. A lost answer
  is recovered by looking the reference up; no answer at all leaves it for the background check, which
  settles it within minutes (made, or marked failed). The request carries an Idempotency-Key: a retry
  finishes the same link.
- **While a link is open**, the changes that would make its amount wrong are refused: the grand total
  or payment mode (order edit), cancelling the order, and a payment recorded by hand. The order page's
  cancel dialog cancels the link first.
- **Cancelling** asks Razorpay first. Razorpay refuses for a paid or expired link; then its real state
  is recorded instead (a fresh payment lands on the order).
- **A payment** is recorded (method `RAZORPAY`, reference = Razorpay's payment id, with the link, how
  the customer paid, Razorpay's fee and its GST) only after `GET /payments/{id}` at Razorpay shows it
  captured, in INR, for the link's Razorpay order. The pair (method, reference) is unique, so a
  payment is recorded once however often it is reported. Then the order's totals are recomputed and the
  "payment received" email is queued.
  - Money that would take the order past its total is not recorded: it is audited
    (`payment.not_recorded`) and the owner is alerted to refund it.
  - Money for a cancelled or returned order is recorded (the books stay true) and the owner is alerted.
  - A Razorpay payment is never voided (database check `payments_razorpay_chk`): it is refunded.

**Refunds through Razorpay** (`gateway_refunds`):

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: checks + two-step code, saved, owner alerted
  REQUESTED --> PENDING: Razorpay accepted it
  REQUESTED --> PROCESSED: done at once
  REQUESTED --> FAILED: Razorpay refused (reason shown)
  REQUESTED --> REQUESTED: no answer, sent again with the same key
  PENDING --> PROCESSED: money sent (refunds row added)
  PENDING --> FAILED: Razorpay gave up (owner alerted)
```

- The amount may not exceed the payment minus its refunds **and the refunds still on their way**
  (REQUESTED or PENDING), checked under the order lock and again by a deferred database trigger. The
  manual refund form counts them too.
- The two-step code (or the password while two-step sign-in is off) is checked after the amount, inside
  the same transaction, so a refused refund never uses up a code. The code and password are left out of
  the stored idempotency hash.
- Each request has its own `X-Refund-Idempotency` key and our id as Razorpay's `receipt`; a request that
  got no answer is sent again with the same key (after 1, 5 and 15 minutes, 1, 3 and 6 hours), and a
  refund that went through is found by its receipt. So it is never refunded twice.
- Only a PROCESSED refund counts: it adds the unchangeable `refunds` row (method `RAZORPAY`, reference
  = Razorpay's refund id), the order's refunded total follows and the "refund issued" email is queued.
  A settled refund never changes again (trigger `guard_gateway_refund_update`).
- Refunds made in the Razorpay Dashboard arrive by webhook and are recorded the same way
  (`external = true`, reason "Refunded in the Razorpay Dashboard").

**Daily reconciliation** (`reconciliation_runs`, `reconciliation.service.ts`): from 2 am business time
the worker compares yesterday (one row per business-local day; any of the last 60 days can be run again
by hand):
1. Razorpay's lists of the day's payments and refunds are read, 100 at a time, by creation time.
2. What a lost webhook would have recorded is recorded through the same code: the payments of the
   shop's links (links whose Razorpay order is not known yet are read first) and processed refunds of
   the shop's payments, including Dashboard refunds. These are listed as **fixed**.
3. What still differs is listed: a captured payment the shop has not recorded, a shop payment Razorpay
   does not show as captured, different amounts, a processed refund the shop has not recorded (or the
   other way round), and refunds through Razorpay still REQUESTED or PENDING after 24 hours.

The day is MATCHED or DIFFERENCES (the owner is emailed once that day), or FAILED when Razorpay could
not be asked: retried every 30 minutes, and the owner is emailed after 16 failed tries. A refusal of a
single fix-up (an unknown link, say) does not stop the run; no answer at all does.

**Webhooks** (`POST /api/webhooks/razorpay`, `webhook_events`): the signature is checked on the exact
bytes first, then the event is stored once under Razorpay's event id with only the ids it is about,
and answered at once. The webhook worker (`modules/webhooks`, on the admin app: woken at once, and
every minute) handles it right after: it reads the link or refund from Razorpay's API (so a repeated or
out-of-order event is harmless), retries failures for about a day, then marks it FAILED and alerts the
owner. Handled events are deleted after 30 days. The Razorpay worker (`razorpay.worker.ts`, every 5
minutes) settles links left CREATING, reads open links and refunds on their way (every 10 minutes
without a webhook, every 2 hours with one) and resends unanswered refunds.

## 4. Shipping lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING: shipment created
  PENDING --> BOOKED: AWB assigned
  BOOKED --> READY_FOR_PICKUP
  PENDING --> CANCELLED
  BOOKED --> CANCELLED
  READY_FOR_PICKUP --> CANCELLED
  BOOKED --> PICKED_UP
  READY_FOR_PICKUP --> PICKED_UP
  PICKED_UP --> IN_TRANSIT
  IN_TRANSIT --> OUT_FOR_DELIVERY
  OUT_FOR_DELIVERY --> DELIVERED
  OUT_FOR_DELIVERY --> DELIVERY_FAILED
  DELIVERY_FAILED --> OUT_FOR_DELIVERY: re-attempt
  DELIVERY_FAILED --> RTO_INITIATED
  IN_TRANSIT --> RTO_INITIATED
  RTO_INITIATED --> RTO_IN_TRANSIT
  RTO_IN_TRANSIT --> RTO_DELIVERED
  DELIVERED --> [*]
  RTO_DELIVERED --> [*]
  CANCELLED --> [*]
```

Rules
- A shipment can be created only for CONFIRMED/PACKED orders; at most one non-cancelled shipment per
  order (`active_for_order_id` UNIQUE). Package weight and dimensions are required.
- **Booking with an API provider** is two-phase: (1) insert the shipment as PENDING and commit;
  (2) call the provider with a timeout, using the shipment id as the provider order reference;
  (3) apply the result in a new transaction: success → BOOKED with AWB; definite rejection →
  CANCELLED with `last_error`; timeout/5xx → stays PENDING with `booking_uncertain = true`. An
  uncertain booking must be reconciled (look up by reference) before any new booking is allowed.
- Cancellation is allowed only before pickup (PENDING, BOOKED, READY_FOR_PICKUP); the provider is
  asked to cancel first.
- **Events** (manual, webhook, sync) are normalized to `ShipmentStatus`, stored with a unique
  `dedupe_key` (duplicates ignored) and then applied: the shipment moves to the event's status only
  if the event is newer than `last_event_at` or ranks further along the lifecycle; terminal states
  (DELIVERED, RTO_DELIVERED, CANCELLED) never regress. Old events are still stored for history.
- Order coupling: first post-handover status ⇒ order SHIPPED (stock deducted once); DELIVERED ⇒ order
  DELIVERED + COD collection; RTO_DELIVERED ⇒ an RTO return (REQUESTED, all items) is opened for
  inspection — stock is restored only when the admin receives it (good vs damaged units), which also
  moves the order to RETURNED. RTO charges are recorded on the shipment.
- Courier API errors are logged with the request id and surfaced to the admin; they never modify
  order or inventory rows.

## 5. Returns lifecycle

`REQUESTED → RECEIVED` (inventory restored per inspected unit) or `REQUESTED → CANCELLED`. A return
may also be created directly as RECEIVED. Customer returns require a DELIVERED order; RTO returns a
SHIPPED order. Σ returned quantity per order item (non-cancelled returns) ≤ ordered quantity — the limit
is per unit, so a partly returned parcel can be followed by another return for the remaining units.
When all ordered units are received back, the order becomes RETURNED. Refunds are recorded separately in
payments. Cancelling an order cancels its issued invoice too (since 30 Nov 2026, the owner's choice;
a GST return already filed may still need a credit note from the CA); a returned order keeps its
invoice until it is cancelled explicitly (the number is kept; a new invoice can be issued later if
needed).

**Website return requests** (storefront step 7; `return_requests`): `PENDING → APPROVED` or
`PENDING → DECLINED`, never changed after. The customer asks within the return window (a shop rule,
days after delivery) for units not already in a return, one waiting request per order, with up to 4
photos. The owner is emailed; **accepting** records the customer return (REQUESTED, as above, with the
customer's reason) in the same transaction, and the customer gets "return requested"; **declining**
needs a reason, which the customer gets in the "return declined" email. Pickup, receiving and the refund
then follow the returns above.
