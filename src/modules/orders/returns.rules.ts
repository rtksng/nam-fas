/**
 * Return quantity rules (pure, client-safe). See docs/lifecycles.md §5:
 * Σ quantity of non-cancelled returns per order item ≤ ordered quantity; inventory is restored only when
 * a return is received (every returned unit inspected as restocked or damaged); the order becomes
 * RETURNED when the received returns cover every ordered unit.
 */

export type ReturnStatusValue = "REQUESTED" | "RECEIVED" | "CANCELLED";

/** One return line as stored: the units of an order item in a return with the return's status. */
export interface ReturnedUnits {
  orderItemId: string;
  quantity: number;
  status: ReturnStatusValue;
}

export interface ItemReturnState {
  ordered: number;
  /** Units in REQUESTED (not yet received) returns. */
  requested: number;
  /** Units in RECEIVED returns. */
  received: number;
  /** ordered − requested − received (never negative). */
  returnable: number;
}

/** Per order item: ordered, requested, received and still-returnable units. */
export function computeReturnState(
  items: readonly { id: string; quantity: number }[],
  returned: readonly ReturnedUnits[],
): Map<string, ItemReturnState> {
  const state = new Map<string, ItemReturnState>();
  for (const item of items) {
    state.set(item.id, { ordered: item.quantity, requested: 0, received: 0, returnable: item.quantity });
  }
  for (const entry of returned) {
    const item = state.get(entry.orderItemId);
    if (!item || entry.status === "CANCELLED") continue;
    if (entry.status === "REQUESTED") item.requested += entry.quantity;
    else item.received += entry.quantity;
  }
  for (const item of state.values()) {
    item.returnable = Math.max(0, item.ordered - item.requested - item.received);
  }
  return state;
}

/** True when at least one unit of the order can still be returned. */
export function hasReturnableUnits(state: ReadonlyMap<string, ItemReturnState>): boolean {
  for (const item of state.values()) if (item.returnable > 0) return true;
  return false;
}

/** True when received returns cover every ordered unit (the order becomes RETURNED). */
export function isFullyReturned(state: ReadonlyMap<string, ItemReturnState>): boolean {
  if (state.size === 0) return false;
  for (const item of state.values()) if (item.received < item.ordered) return false;
  return true;
}

export type ReturnIssueKind =
  "unknown_item" | "duplicate_item" | "invalid_quantity" | "exceeds_returnable" | "missing_item";

export interface ReturnIssue {
  kind: ReturnIssueKind;
  /** Index of the offending line in the request (absent for items missing from the request). */
  index?: number;
  orderItemId: string;
  message: string;
}

/** Validates requested return quantities against what each order item still allows. */
export function validateReturnLines(
  state: ReadonlyMap<string, ItemReturnState>,
  lines: readonly { orderItemId: string; quantity: number }[],
): ReturnIssue[] {
  const issues: ReturnIssue[] = [];
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    const item = state.get(line.orderItemId);
    if (!item) {
      issues.push({
        kind: "unknown_item",
        index,
        orderItemId: line.orderItemId,
        message: "This item is not part of the order.",
      });
      return;
    }
    if (seen.has(line.orderItemId)) {
      issues.push({
        kind: "duplicate_item",
        index,
        orderItemId: line.orderItemId,
        message: "The same item is listed more than once.",
      });
      return;
    }
    seen.add(line.orderItemId);
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      issues.push({
        kind: "invalid_quantity",
        index,
        orderItemId: line.orderItemId,
        message: "Return quantities must be positive whole numbers.",
      });
      return;
    }
    if (line.quantity > item.returnable) {
      issues.push({
        kind: "exceeds_returnable",
        index,
        orderItemId: line.orderItemId,
        message:
          item.returnable === 0
            ? "All units of this item are already returned or part of an open return."
            : `Only ${item.returnable} unit(s) of this item can still be returned (requested ${line.quantity}).`,
      });
    }
  });
  return issues;
}

export interface ReceiveLine {
  orderItemId: string;
  restockedQuantity: number;
  damagedQuantity: number;
}

/**
 * Validates an inspection result: exactly one line per returned item, and restocked + damaged must
 * equal the returned quantity (every unit is either sellable again or recorded as damaged).
 */
export function validateReceiveLines(
  returnItems: readonly { orderItemId: string; quantity: number }[],
  lines: readonly ReceiveLine[],
): ReturnIssue[] {
  const issues: ReturnIssue[] = [];
  const expected = new Map(returnItems.map((item) => [item.orderItemId, item.quantity]));
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    const quantity = expected.get(line.orderItemId);
    if (quantity === undefined) {
      issues.push({
        kind: "unknown_item",
        index,
        orderItemId: line.orderItemId,
        message: "This item is not part of the return.",
      });
      return;
    }
    if (seen.has(line.orderItemId)) {
      issues.push({
        kind: "duplicate_item",
        index,
        orderItemId: line.orderItemId,
        message: "The same item is listed more than once.",
      });
      return;
    }
    seen.add(line.orderItemId);
    const { restockedQuantity, damagedQuantity } = line;
    if (
      !Number.isSafeInteger(restockedQuantity) ||
      !Number.isSafeInteger(damagedQuantity) ||
      restockedQuantity < 0 ||
      damagedQuantity < 0
    ) {
      issues.push({
        kind: "invalid_quantity",
        index,
        orderItemId: line.orderItemId,
        message: "Quantities must be whole numbers (0 or more).",
      });
      return;
    }
    if (restockedQuantity + damagedQuantity !== quantity) {
      issues.push({
        kind: "invalid_quantity",
        index,
        orderItemId: line.orderItemId,
        message: `${quantity} unit(s) were returned: record each one as restocked or damaged (got ${restockedQuantity + damagedQuantity}).`,
      });
    }
  });
  for (const item of returnItems) {
    if (!seen.has(item.orderItemId) && !issues.some((issue) => issue.orderItemId === item.orderItemId)) {
      issues.push({
        kind: "missing_item",
        orderItemId: item.orderItemId,
        message: "Record the inspection result for every returned item.",
      });
    }
  }
  return issues;
}
