import { db } from "../config/firebase.js";
import { COLLECTIONS } from "../config/constants.js";

/*
=========================================================
ADMIN OVERVIEW
=========================================================

Everything the admin dashboard shows, counted here so the
browser never downloads whole collections to add them up.

Only totals and a short list of recent orders leave the
server — no buyer phone numbers or delivery addresses.

Reads only the fields it needs (select()). At today's size
(hundreds of documents) a scan is cheap; if a collection
grows into the tens of thousands, swap the scans for
Firestore count()/sum() aggregations per status.

The payment service owns the marketplace collections; the
names match payment/biashnet-mpesa-api/config/collections.js.
=========================================================
*/

const SUB_ORDERS = "marketplaceSubOrders";
const PAYMENTS = "marketplacePayments";
const WITHDRAWALS = "marketplaceWithdrawals";

/*
 * An order counts as a sale once the buyer's money has arrived — every
 * status from PAID onwards that wasn't then cancelled or refunded.
 */
const PAID_ORDER_STATUSES = new Set([
  "PAID",
  "PROCESSING",
  "READY_FOR_DELIVERY",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "COMPLETED",
  "PARTIALLY_FULFILLED"
]);

const AWAITING_PAYMENT_STATUSES = new Set(["PENDING_PAYMENT", "PAYMENT_INITIATED"]);

const IN_FULFILMENT_STATUSES = new Set(["PAID", "PROCESSING", "READY_FOR_DELIVERY", "OUT_FOR_DELIVERY"]);

const DAY_MS = 24 * 60 * 60 * 1000;
const TREND_DAYS = 14;

function toMillis(value) {
  if (!value) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function toIso(value) {
  const ms = toMillis(value);
  return ms === null ? null : new Date(ms).toISOString();
}

function money(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function tally(docs, field) {
  return docs.reduce((counts, doc) => {
    const key = String(doc.get(field) ?? "unknown");
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
}

/*
 * users/{uid}.roles is a { buyer, seller } map on most records, but older
 * ones store a single string, and some only have `role`.
 */
function hasRole(doc, role) {
  const roles = doc.get("roles");
  if (roles && typeof roles === "object" && !Array.isArray(roles)) return roles[role] === true;
  if (Array.isArray(roles)) return roles.includes(role);
  if (typeof roles === "string") return roles === role;
  return doc.get("role") === role;
}

function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export const adminOverviewService = {
  async getOverview() {
    const now = Date.now();
    const weekAgo = now - 7 * DAY_MS;
    const trendStart = new Date(now - (TREND_DAYS - 1) * DAY_MS);
    trendStart.setUTCHours(0, 0, 0, 0);

    const [users, products, orders, subOrders, payments, withdrawals] = await Promise.all([
      db.collection(COLLECTIONS.USERS).select("roles", "role", "createdAt").get(),
      db.collection(COLLECTIONS.PRODUCTS).select("status").get(),
      db
        .collection(COLLECTIONS.ORDERS)
        .select("orderId", "status", "buyerTotal", "subtotal", "commissionAmount", "productName", "quantity", "createdAt")
        .get(),
      db.collection(SUB_ORDERS).select("status").get(),
      db.collection(PAYMENTS).select("status", "amount").get(),
      db.collection(WITHDRAWALS).select("status", "amount").get()
    ]);

    /* ---------------- People ---------------- */

    const userDocs = users.docs;
    const people = {
      total: userDocs.length,
      buyers: userDocs.filter((doc) => hasRole(doc, "buyer")).length,
      sellers: userDocs.filter((doc) => hasRole(doc, "seller")).length,
      newThisWeek: userDocs.filter((doc) => (toMillis(doc.get("createdAt")) || 0) >= weekAgo).length
    };

    /* ---------------- Listings ---------------- */

    const productStatus = tally(products.docs, "status");
    const listings = {
      total: products.size,
      live: (productStatus.approved || 0) + (productStatus.active || 0),
      pending: productStatus.pending || 0,
      rejected: productStatus.rejected || 0,
      inactive: productStatus.inactive || 0
    };

    /* ---------------- Orders & money ---------------- */

    const orderDocs = orders.docs;
    const orderStatus = tally(orderDocs, "status");

    let revenue = 0;
    let commission = 0;
    let paidCount = 0;
    let revenueThisWeek = 0;

    const trend = new Map();
    for (let i = 0; i < TREND_DAYS; i += 1) {
      trend.set(dayKey(trendStart.getTime() + i * DAY_MS), { orders: 0, revenue: 0 });
    }

    orderDocs.forEach((doc) => {
      const status = doc.get("status");
      const created = toMillis(doc.get("createdAt"));
      const total = money(doc.get("buyerTotal") ?? doc.get("subtotal"));
      const paid = PAID_ORDER_STATUSES.has(status);

      if (paid) {
        paidCount += 1;
        revenue += total;
        commission += money(doc.get("commissionAmount"));
        if (created && created >= weekAgo) revenueThisWeek += total;
      }

      if (created && created >= trendStart.getTime()) {
        const day = trend.get(dayKey(created));
        if (day) {
          day.orders += 1;
          if (paid) day.revenue += total;
        }
      }
    });

    const countWhere = (set) => orderDocs.filter((doc) => set.has(doc.get("status"))).length;

    const ordersSummary = {
      total: orderDocs.length,
      paid: paidCount,
      awaitingPayment: countWhere(AWAITING_PAYMENT_STATUSES),
      inFulfilment: countWhere(IN_FULFILMENT_STATUSES),
      completed: orderStatus.COMPLETED || 0,
      cancelled: (orderStatus.CANCELLED || 0) + (orderStatus.REFUNDED || 0),
      byStatus: orderStatus
    };

    const recentOrders = orderDocs
      .map((doc) => ({
        id: doc.id,
        orderId: doc.get("orderId") || doc.id,
        productName: doc.get("productName") || "",
        quantity: doc.get("quantity") || 1,
        total: money(doc.get("buyerTotal") ?? doc.get("subtotal")),
        status: doc.get("status") || "",
        createdAt: toIso(doc.get("createdAt")),
        createdMs: toMillis(doc.get("createdAt")) || 0
      }))
      .sort((a, b) => b.createdMs - a.createdMs)
      .slice(0, 8)
      .map(({ createdMs, ...order }) => order);

    /* ---------------- Operations needing attention ---------------- */

    const subOrderStatus = tally(subOrders.docs, "status");
    const paymentStatus = tally(payments.docs, "status");
    const withdrawalStatus = tally(withdrawals.docs, "status");

    const completedWithdrawals = withdrawals.docs
      .filter((doc) => doc.get("status") === "COMPLETED")
      .reduce((sum, doc) => sum + money(doc.get("amount")), 0);

    const operations = {
      awaitingDropoff: subOrderStatus.PENDING_DROPOFF || 0,
      atStore: subOrderStatus.AT_BIASHNET || 0,
      nonCompliant: subOrderStatus.NON_COMPLIANT || 0,
      paymentsFailed: paymentStatus.FAILED || 0,
      refundsPending: paymentStatus.REFUND_PENDING || 0,
      withdrawalsFailed: withdrawalStatus.FAILED || 0,
      withdrawalsPending: (withdrawalStatus.PENDING || 0) + (withdrawalStatus.PROCESSING || 0),
      withdrawnTotal: completedWithdrawals
    };

    return {
      generatedAt: new Date(now).toISOString(),
      people,
      listings,
      orders: ordersSummary,
      money: {
        revenue,
        revenueThisWeek,
        commission,
        averageOrder: paidCount ? revenue / paidCount : 0
      },
      operations,
      trend: Array.from(trend, ([date, day]) => ({ date, ...day })),
      recentOrders
    };
  }
};

export default adminOverviewService;
