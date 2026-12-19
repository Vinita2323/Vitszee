import Seller from "../models/seller.js";
import Category from "../models/category.js";
import { distanceMeters } from "../utils/geoUtils.js";
import { getCachedRoute } from "./mapsRouteService.js";
import {
  HANDLING_FEE_STRATEGY,
  isWalletRedemptionReducesPayableEnabled,
  isServerSideCouponEngineEnabled,
} from "../constants/finance.js";
import {
  calculateHandlingFee,
  generateOrderPaymentBreakdown,
  hydrateOrderItems,
} from "./finance/pricingService.js";
import { computeOrderDiscount } from "./finance/couponService.js";
import { resolveDeliveryEstimateForSellers } from "./deliveryEstimate.js";
import {
  DELIVERY_LANE,
  getCourierQuoteForSeller,
  loadSellerForPricing,
  resolveDeliveryLane,
} from "./finance/courierPricingService.js";

// Cost the platform bears for delivery: the courier quote on courier shipments, else rider payout.
function logisticsCostOf(breakdown = {}) {
  const courierAmount = Number(breakdown?.snapshots?.courierQuote?.amount);
  if (Number.isFinite(courierAmount) && courierAmount > 0) return courierAmount;
  return Number(breakdown?.riderPayoutTotal || 0);
}

function normalizeLocation(location = null) {
  const lat = Number(location?.lat);
  const lng = Number(location?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  return { lat, lng };
}

export function groupHydratedItemsBySeller(hydratedItems = []) {
  const grouped = new Map();
  for (const item of hydratedItems) {
    const sellerId = String(item?.sellerId || "");
    if (!sellerId) {
      const err = new Error("Unable to resolve seller for one or more checkout items");
      err.statusCode = 400;
      throw err;
    }
    if (!grouped.has(sellerId)) {
      grouped.set(sellerId, []);
    }
    grouped.get(sellerId).push(item);
  }
  return grouped;
}

async function computeDistanceKmForSeller({ sellerId, addressLocation, session = null }) {
  const normalizedLocation = normalizeLocation(addressLocation);
  if (!normalizedLocation) return { distanceKm: 0, distanceSource: "haversine" };

  const query = Seller.findById(sellerId).select("location").lean();
  if (session) query.session(session);
  const seller = await query;
  if (!seller) {
    const err = new Error("Seller not found");
    err.statusCode = 404;
    throw err;
  }
  const coords = seller?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return { distanceKm: 0, distanceSource: "haversine" };

  const [sellerLng, sellerLat] = coords;
  
  const route = await getCachedRoute(
    { lat: Number(sellerLat), lng: Number(sellerLng) },
    { lat: normalizedLocation.lat, lng: normalizedLocation.lng },
    "driving",
    null,
    "delivery"
  );

  let distanceInMeters;
  let distanceSource = "google_routes";

  if (route && route.distanceMeters != null && !route.degraded) {
    distanceInMeters = route.distanceMeters;
  } else {
    distanceInMeters = distanceMeters(
      normalizedLocation.lat,
      normalizedLocation.lng,
      Number(sellerLat),
      Number(sellerLng),
    );
    distanceSource = "haversine_fallback";
  }

  const distanceKm = Number((distanceInMeters / 1000).toFixed(3));
  const durationSeconds = route && route.duration != null && !route.degraded ? route.duration : null;

  return { distanceKm, distanceSource, durationSeconds };
}

function sumField(rows, field) {
  return Number(
    rows.reduce((sum, row) => sum + Number(row?.[field] || 0), 0).toFixed(2),
  );
}

function round2(value) {
  return Number((Number(value || 0)).toFixed(2));
}

function buildAggregateBreakdown(sellerBreakdowns = []) {
  const aggregate = {
    currency: sellerBreakdowns[0]?.currency || "INR",
    productSubtotal: sumField(sellerBreakdowns, "productSubtotal"),
    deliveryFeeCharged: sumField(sellerBreakdowns, "deliveryFeeCharged"),
    handlingFeeCharged: sumField(sellerBreakdowns, "handlingFeeCharged"),
    tipTotal: sumField(sellerBreakdowns, "tipTotal"),
    discountTotal: sumField(sellerBreakdowns, "discountTotal"),
    taxTotal: sumField(sellerBreakdowns, "taxTotal"),
    grandTotal: sumField(sellerBreakdowns, "grandTotal"),
    // Audit Phase 4 (C-1): expose pre-wallet `grossTotal`, the per-checkout
    // `walletAmount` redeemed, and the post-wallet `payableAmount` so the
    // frontend can render the customer-payable line without doing client
    // math. `grandTotal` and `payableAmount` are identical when the flag
    // is on; when the flag is off `payableAmount === grossTotal === grandTotal`.
    grossTotal: sumField(sellerBreakdowns, "grossTotal"),
    walletAmount: sumField(sellerBreakdowns, "walletAmount"),
    payableAmount: sumField(sellerBreakdowns, "payableAmount"),
    sellerPayoutTotal: sumField(sellerBreakdowns, "sellerPayoutTotal"),
    adminProductCommissionTotal: sumField(sellerBreakdowns, "adminProductCommissionTotal"),
    riderPayoutBase: sumField(sellerBreakdowns, "riderPayoutBase"),
    riderPayoutDistance: sumField(sellerBreakdowns, "riderPayoutDistance"),
    riderPayoutBonus: sumField(sellerBreakdowns, "riderPayoutBonus"),
    riderTipAmount: sumField(sellerBreakdowns, "riderTipAmount"),
    riderPayoutTotal: sumField(sellerBreakdowns, "riderPayoutTotal"),
    platformLogisticsMargin: sumField(sellerBreakdowns, "platformLogisticsMargin"),
    platformTotalEarning: sumField(sellerBreakdowns, "platformTotalEarning"),
    codCollectedAmount: sumField(sellerBreakdowns, "codCollectedAmount"),
    codRemittedAmount: sumField(sellerBreakdowns, "codRemittedAmount"),
    codPendingAmount: sumField(sellerBreakdowns, "codPendingAmount"),
    distanceKmActual: sumField(sellerBreakdowns, "distanceKmActual"),
    distanceKmRounded: sumField(sellerBreakdowns, "distanceKmRounded"),
    snapshots: {
      perSeller: sellerBreakdowns.map((row, index) => ({
        index,
        sellerId: row.sellerId,
        snapshots: row.snapshots || {},
      })),
    },
    lineItems: sellerBreakdowns.flatMap((row) =>
      (Array.isArray(row.lineItems) ? row.lineItems : []).map((lineItem) => ({
        ...lineItem,
        sellerId: row.sellerId,
      })),
    ),
  };
  return aggregate;
}

function allocateCheckoutTipToSellerBreakdowns(
  sellerBreakdownEntries = [],
  totalTipAmount = 0,
) {
  const normalizedTip = round2(totalTipAmount);
  if (!Number.isFinite(normalizedTip) || normalizedTip <= 0 || sellerBreakdownEntries.length === 0) {
    return;
  }

  // Rider tips only go to local (captain) deliveries. Courier shipments have no rider to pay,
  // so they never absorb a tip.
  const tipEntries = sellerBreakdownEntries.filter(
    (entry) => entry?.lane !== DELIVERY_LANE.COURIER,
  );
  if (tipEntries.length === 0) return;

  const totalBase = tipEntries.reduce(
    (sum, entry) => sum + Number(entry?.breakdown?.grandTotal || 0),
    0,
  );

  let allocatedSoFar = 0;
  tipEntries.forEach((entry, index) => {
    const breakdown = entry?.breakdown;
    if (!breakdown) return;

    let allocatedTip = 0;
    if (index === tipEntries.length - 1) {
      allocatedTip = round2(normalizedTip - allocatedSoFar);
    } else if (totalBase > 0) {
      allocatedTip = round2(
        (Number(breakdown.grandTotal || 0) / totalBase) * normalizedTip,
      );
      allocatedSoFar = round2(allocatedSoFar + allocatedTip);
    }

    breakdown.tipTotal = round2(Number(breakdown.tipTotal || 0) + allocatedTip);
    breakdown.riderTipAmount = round2(
      Number(breakdown.riderTipAmount || 0) + allocatedTip,
    );
    breakdown.riderPayoutTotal = round2(
      Number(breakdown.riderPayoutTotal || 0) + allocatedTip,
    );
    breakdown.grandTotal = round2(Number(breakdown.grandTotal || 0) + allocatedTip);
  });
}

async function computeGlobalHandlingFeeForCheckout(hydratedItems = [], { session = null } = {}) {
  const headerIds = Array.from(
    new Set(hydratedItems.map((item) => String(item?.headerCategoryId || "")).filter(Boolean)),
  );
  if (headerIds.length === 0) {
    return {
      handlingFeeCharged: 0,
      handlingCategoryUsed: null,
    };
  }

  const categoryQuery = Category.find({ _id: { $in: headerIds } })
    .select("_id name handlingFees handlingFeeType handlingFeeValue")
    .lean();
  if (session) categoryQuery.session(session);
  const categories = await categoryQuery;
  const categoryById = new Map(categories.map((category) => [String(category._id), category]));

  const handling = calculateHandlingFee(hydratedItems, {
    handlingFeeStrategy: HANDLING_FEE_STRATEGY.HIGHEST_CATEGORY_FEE,
    categoryById,
  });

  return {
    handlingFeeCharged: Number(handling.handlingFeeCharged || 0),
    handlingCategoryUsed: handling.handlingCategoryUsed || null,
  };
}

function applyGlobalHandlingFeeToSellerBreakdowns(
  sellerBreakdownEntries = [],
  globalHandling = { handlingFeeCharged: 0, handlingCategoryUsed: null },
) {
  const fee = Number(globalHandling?.handlingFeeCharged || 0);
  if (!Number.isFinite(fee) || fee <= 0 || sellerBreakdownEntries.length === 0) return;

  const usedHeaderId = String(globalHandling?.handlingCategoryUsed?.headerCategoryId || "");
  let chosenSellerId = null;
  if (usedHeaderId) {
    for (const entry of sellerBreakdownEntries) {
      const entryItems = Array.isArray(entry?.items) ? entry.items : [];
      if (entryItems.some((item) => String(item?.headerCategoryId || "") === usedHeaderId)) {
        chosenSellerId = entry.sellerId;
        break;
      }
    }
  }
  if (!chosenSellerId) {
    chosenSellerId = sellerBreakdownEntries[0]?.sellerId || null;
  }

  for (const entry of sellerBreakdownEntries) {
    const breakdown = entry?.breakdown;
    if (!breakdown) continue;

    const shouldCharge = chosenSellerId && entry.sellerId === chosenSellerId;
    const handlingFeeCharged = shouldCharge ? fee : 0;

    breakdown.handlingFeeCharged = handlingFeeCharged;
    breakdown.snapshots = breakdown.snapshots && typeof breakdown.snapshots === "object"
      ? breakdown.snapshots
      : {};
    breakdown.snapshots.handlingFeeStrategy = HANDLING_FEE_STRATEGY.HIGHEST_CATEGORY_FEE;
    breakdown.snapshots.handlingCategoryUsed = shouldCharge
      ? globalHandling.handlingCategoryUsed || {}
      : {};

    const productSubtotal = Number(breakdown.productSubtotal || 0);
    const deliveryFeeCharged = Number(breakdown.deliveryFeeCharged || 0);
    const discountTotal = Number(breakdown.discountTotal || 0);
    const taxTotal = Number(breakdown.taxTotal || 0);
    const riderPayoutTotal = Number(breakdown.riderPayoutTotal || 0);
    const adminProductCommissionTotal = Number(breakdown.adminProductCommissionTotal || 0);

    // Audit Phase 4 (C-1): handling-fee re-compute resets grandTotal to the
    // pre-tip, pre-wallet value. Wallet allocation is applied later (after
    // `allocateCheckoutTipToSellerBreakdowns`) by
    // `applyWalletAllocationToSellerBreakdowns` so it can clamp against the
    // full payable (gross + tip), matching the frontend's clamp.
    const grossTotal = round2(
      productSubtotal + deliveryFeeCharged + handlingFeeCharged - discountTotal + taxTotal,
    );

    breakdown.grossTotal = grossTotal;
    breakdown.grandTotal = grossTotal;
    breakdown.payableAmount = grossTotal;
    breakdown.walletAmount = 0;
    breakdown.platformLogisticsMargin = round2(
      deliveryFeeCharged + handlingFeeCharged - logisticsCostOf(breakdown),
    );
    breakdown.platformTotalEarning = round2(
      adminProductCommissionTotal + breakdown.platformLogisticsMargin,
    );
  }
}

// Audit Phase 5 (H-6): when the server-side coupon engine returns
// `freeDelivery: true`, zero out the customer-facing delivery fee on
// every seller breakdown. The rider keeps their full payout (the
// platform absorbs the campaign cost), so we only adjust
// `deliveryFeeCharged`, `grossTotal`, `grandTotal`, `payableAmount`,
// and `platformLogisticsMargin`. Runs AFTER handling-fee allocation
// (so `grossTotal` exists) and BEFORE tip/wallet allocation (so they
// allocate against the post-rebate grandTotal).
function applyFreeDeliveryToSellerBreakdowns(sellerBreakdownEntries = []) {
  for (const entry of sellerBreakdownEntries) {
    const breakdown = entry?.breakdown;
    if (!breakdown) continue;
    const oldDeliveryFee = round2(Number(breakdown.deliveryFeeCharged || 0));
    if (oldDeliveryFee <= 0) {
      breakdown.snapshots = breakdown.snapshots && typeof breakdown.snapshots === "object"
        ? breakdown.snapshots
        : {};
      breakdown.snapshots.freeDeliveryRebate = 0;
      continue;
    }
    breakdown.deliveryFeeCharged = 0;
    breakdown.grossTotal = round2(Number(breakdown.grossTotal || 0) - oldDeliveryFee);
    breakdown.grandTotal = round2(Number(breakdown.grandTotal || 0) - oldDeliveryFee);
    breakdown.payableAmount = breakdown.grandTotal;
    const handlingFeeCharged = Number(breakdown.handlingFeeCharged || 0);
    const riderPayoutTotal = Number(breakdown.riderPayoutTotal || 0);
    const adminProductCommissionTotal = Number(breakdown.adminProductCommissionTotal || 0);
    // Platform now collects only the handling fee against the rider
    // payout — typically a loss, which is the campaign cost we want to
    // attribute to the free-delivery coupon for finance reconciliation.
    breakdown.platformLogisticsMargin = round2(handlingFeeCharged - logisticsCostOf(breakdown));
    breakdown.platformTotalEarning = round2(
      adminProductCommissionTotal + breakdown.platformLogisticsMargin,
    );
    breakdown.snapshots = breakdown.snapshots && typeof breakdown.snapshots === "object"
      ? breakdown.snapshots
      : {};
    breakdown.snapshots.freeDeliveryRebate = oldDeliveryFee;
  }
}

// Audit Phase 4 (C-1): allocate the checkout-group-level walletAmount
// across sellers proportionately by their post-tip grandTotal, then
// subtract it from each seller's grandTotal. Runs AFTER tip allocation
// so the clamp ceiling matches the frontend's clamp.
//
// When the flag is off, this is a no-op — `breakdown.walletAmount` stays
// at 0 and `grandTotal` is the legacy pre-wallet amount.
function applyWalletAllocationToSellerBreakdowns(
  sellerBreakdownEntries = [],
  totalWalletAmount = 0,
) {
  if (!isWalletRedemptionReducesPayableEnabled()) return;

  const normalizedWallet = round2(totalWalletAmount);
  if (!Number.isFinite(normalizedWallet) || normalizedWallet <= 0 || sellerBreakdownEntries.length === 0) {
    return;
  }

  const totalBase = sellerBreakdownEntries.reduce(
    (sum, entry) => sum + Number(entry?.breakdown?.grandTotal || 0),
    0,
  );
  const cappedWallet = Math.min(normalizedWallet, round2(totalBase));
  if (cappedWallet <= 0) return;

  let allocatedSoFar = 0;
  sellerBreakdownEntries.forEach((entry, index) => {
    const breakdown = entry?.breakdown;
    if (!breakdown) return;

    const grandTotal = Number(breakdown.grandTotal || 0);
    let allocation;
    if (index === sellerBreakdownEntries.length - 1) {
      allocation = round2(cappedWallet - allocatedSoFar);
    } else if (totalBase > 0) {
      allocation = round2((grandTotal / totalBase) * cappedWallet);
      allocatedSoFar = round2(allocatedSoFar + allocation);
    } else {
      allocation = 0;
    }
    allocation = Math.max(0, Math.min(allocation, grandTotal));

    breakdown.walletAmount = round2(Number(breakdown.walletAmount || 0) + allocation);
    breakdown.grandTotal = round2(grandTotal - allocation);
    breakdown.payableAmount = breakdown.grandTotal;
  });
}

export async function buildCheckoutPricingSnapshot({
  orderItems = [],
  address = {},
  tipAmount = 0,
  discountTotal = 0,
  // Audit Phase 4 (C-1): checkout-group-level wallet redemption. Split
  // proportionately to each seller using the subtotal ratio (same rule
  // already used for discount distribution above). Passed through to
  // `generateOrderPaymentBreakdown` which subtracts it from grandTotal
  // when `WALLET_REDEMPTION_REDUCES_PAYABLE` is on. Defaults to 0 so the
  // preview path (which doesn't know walletAmount yet) and existing
  // callers are unaffected.
  walletAmount = 0,
  // Audit Phase 5 (C-2, H-6, H-7): when `SERVER_SIDE_COUPON_ENGINE` is
  // on and a coupon code/id is provided here, the discount is recomputed
  // server-side from the hydrated cart (the `discountTotal` argument is
  // IGNORED to prevent client tampering). `freeDelivery` coupons zero
  // out each seller's `deliveryFeeCharged`. The `couponSnapshot`
  // produced by `computeOrderDiscount` is returned alongside the
  // aggregate breakdown so the placement service can persist it on
  // every Order document for audit and per-user usage counting.
  couponCode = null,
  couponId = null,
  customerId = null,
  paymentMode = "COD",
  session = null,
}) {
  const hydratedItems = await hydrateOrderItems(orderItems, {
    session,
    enforceServerPricing: true,
  });
  if (!hydratedItems.length) {
    const err = new Error("Cannot checkout with empty cart");
    err.statusCode = 400;
    throw err;
  }

  // Audit Phase 5 (C-2): when the flag is ON, route discount through
  // the centralized engine. The client-supplied `discountTotal` is
  // discarded in favour of the server-computed amount so customers
  // cannot self-credit themselves a discount by editing the payload.
  // When the flag is OFF, the legacy client-trust path is preserved
  // bit-for-bit so rollback is an env flip.
  let effectiveDiscount = round2(discountTotal);
  let resolvedCouponSnapshot = null;
  let resolvedCoupon = null;
  let applyFreeDelivery = false;
  if (isServerSideCouponEngineEnabled() && (couponCode || couponId)) {
    const couponResult = await computeOrderDiscount({
      couponCode,
      couponId,
      customerId,
      hydratedItems,
      session,
    });
    if (couponResult) {
      effectiveDiscount = round2(couponResult.discountAmount);
      resolvedCouponSnapshot = couponResult.couponSnapshot;
      resolvedCoupon = couponResult.coupon;
      applyFreeDelivery = !!couponResult.freeDelivery;
    }
  }

  const itemsBySeller = groupHydratedItemsBySeller(hydratedItems);
  const sellerIds = Array.from(itemsBySeller.keys()).sort((a, b) => a.localeCompare(b));
  const sellerBreakdownEntries = [];

  const globalHandling = await computeGlobalHandlingFeeForCheckout(hydratedItems, { session });

  // Pre-compute each seller's subtotal for proportional discount/wallet distribution
  const sellerSubtotals = new Map();
  let totalSubtotal = 0;
  for (const sellerId of sellerIds) {
    const items = itemsBySeller.get(sellerId) || [];
    const subtotal = items.reduce((sum, item) => sum + (item.price || 0) * (item.quantity || 1), 0);
    sellerSubtotals.set(sellerId, subtotal);
    totalSubtotal += subtotal;
  }

  for (const sellerId of sellerIds) {
    const sellerItems = itemsBySeller.get(sellerId) || [];
    const { distanceKm, distanceSource, durationSeconds } = await computeDistanceKmForSeller({
      sellerId,
      addressLocation: address?.location,
      session,
    });
    // Distribute discount proportionally by seller subtotal
    const sellerRatio = totalSubtotal > 0 ? (sellerSubtotals.get(sellerId) || 0) / totalSubtotal : 1 / sellerIds.length;
    const sellerDiscount = round2(effectiveDiscount * sellerRatio);
    // Per-seller wallet allocation is applied LAST (after tip) by
    // `applyWalletAllocationToSellerBreakdowns` so it can clamp against
    // the post-tip grandTotal — matching the customer-facing clamp on the
    // frontend. We deliberately do NOT pass walletAmount through here.
    // Decide the delivery lane BEFORE pricing (same rules as dispatch). Only the Express courier
    // lane gets a real Delhivery quote; local lanes keep the distance formula untouched.
    const seller = await loadSellerForPricing(sellerId, { session });
    const { lane } = await resolveDeliveryLane({ seller, address, paymentMode });
    let courierOverride = null;
    if (lane === DELIVERY_LANE.COURIER) {
      courierOverride = await getCourierQuoteForSeller({
        sellerId,
        seller,
        address,
        items: sellerItems,
        paymentMode,
        codBaseAmount: Math.max(0, (sellerSubtotals.get(sellerId) || 0) - sellerDiscount),
      });
    }
    const breakdown = await generateOrderPaymentBreakdown({
      preHydratedItems: sellerItems,
      distanceKm,
      distanceSource,
      discountTotal: sellerDiscount,
      taxTotal: 0,
      courierOverride,
      session,
    });
    sellerBreakdownEntries.push({
      sellerId,
      lane,
      distanceKm,
      distanceSource,
      durationSeconds,
      items: sellerItems,
      breakdown: {
        ...breakdown,
        sellerId,
      },
    });
  }

  applyGlobalHandlingFeeToSellerBreakdowns(sellerBreakdownEntries, globalHandling);
  // Audit Phase 5 (H-6): free-delivery rebate must run AFTER handling
  // (so `grossTotal` is final on the delivery axis) and BEFORE tip /
  // wallet allocation (so they clamp against the post-rebate grandTotal,
  // matching the frontend math).
  // Free delivery for customers on checkout: zero out any customer delivery
  // charges, but ONLY when a free-delivery coupon was actually applied.
  if (applyFreeDelivery) {
    applyFreeDeliveryToSellerBreakdowns(sellerBreakdownEntries);
  }
  allocateCheckoutTipToSellerBreakdowns(sellerBreakdownEntries, tipAmount);
  // Audit Phase 4 (C-1): subtract wallet redemption from each seller's
  // grandTotal proportionate to their share. No-op when the flag is off.
  applyWalletAllocationToSellerBreakdowns(sellerBreakdownEntries, walletAmount);

  // Final consistency pass: every breakdown should expose a `payableAmount`
  // that equals its `grandTotal`. The tip-allocation step does not touch
  // `payableAmount`, and the wallet-allocation step is a no-op when the
  // flag is off or walletAmount is 0 — so we normalise here so the field
  // is always reliable for consumers (frontend uses it for the
  // "Slide to Pay" line; admin dashboards use it for reconciliation).
  for (const entry of sellerBreakdownEntries) {
    const breakdown = entry?.breakdown;
    if (!breakdown) continue;
    breakdown.payableAmount = round2(Number(breakdown.grandTotal || 0));
  }

  const aggregateBreakdown = buildAggregateBreakdown(
    sellerBreakdownEntries.map((entry) => entry.breakdown),
  );

  const maxDurationSeconds = sellerBreakdownEntries.reduce((max, entry) => {
    return Math.max(max, entry.durationSeconds || 0);
  }, 0);
  const estimatedTimeMins = maxDurationSeconds > 0 ? Math.ceil(maxDurationSeconds / 60) + 15 : 15;
  aggregateBreakdown.estimatedTimeMins = estimatedTimeMins;

  // Quick (intracity) orders are quoted in minutes; courier orders take days, so the
  // backend decides the mode once and ships ready-made text every surface renders.
  aggregateBreakdown.delivery = await resolveDeliveryEstimateForSellers({
    sellerIds: sellerBreakdownEntries.map((entry) => entry.sellerId),
    address,
    estimatedTimeMins,
    paymentMode,
  });

  return {
    hydratedItems,
    sellerBreakdownEntries,
    aggregateBreakdown,
    sellerCount: sellerBreakdownEntries.length,
    itemCount: hydratedItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
    // Audit Phase 5 (C-2 + H-6): `null` when the flag is off OR no
    // coupon was supplied. When present, callers persist this on every
    // Order document so per-user usage counts and audits replay
    // deterministically against the rule that was in effect.
    couponSnapshot: resolvedCouponSnapshot,
    coupon: resolvedCoupon,
    freeDeliveryApplied: applyFreeDelivery,
  };
}

export default {
  buildCheckoutPricingSnapshot,
  groupHydratedItemsBySeller,
};
