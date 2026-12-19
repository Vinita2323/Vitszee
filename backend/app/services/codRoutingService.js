import Order from "../models/order.js";
import logger from "./logger.js";
import { getDelhiveryLocalConfig } from "./delhiveryLocal/delhiveryLocalConfig.js";
import { evaluateLocalEligibility } from "./delhiveryLocal/delhiveryLocalRouting.js";

/**
 * Same-day switch (DELHIVERY_SAME_DAY=true): every in-city order, COD or prepaid, goes to
 * Delhivery Local. No internal captains. Overrides LOCAL_CITY_COURIER_ONLY.
 * Also needs DELHIVERY_LOCAL_ENABLED=true and an account Delhivery has activated for Local.
 */
export function isDelhiverySameDay() {
  return String(process.env.DELHIVERY_SAME_DAY ?? "false").toLowerCase() === "true";
}

/**
 * DELHIVERY_LOCAL_COD_ONLY=true: in-city COD orders go to Delhivery Local, in-city prepaid
 * orders stay on Delhivery courier, and no internal captains are used.
 * Also needs DELHIVERY_LOCAL_ENABLED=true. Takes precedence over the two switches below.
 */
export function isDelhiveryLocalCodOnly() {
  return String(process.env.DELHIVERY_LOCAL_COD_ONLY ?? "false").toLowerCase() === "true";
}

/** paymentMode is authoritative; the legacy payment.method is only used when it is missing. */
export function isCodOrder(order) {
  const mode = String(order?.paymentMode || "").toUpperCase();
  if (mode) return mode === "COD";
  return String(order?.payment?.method || "").toLowerCase() === "cash";
}

/** Whether dispatch may consider Delhivery Local for an order paid this way. */
export function isLocalDispatchAllowed(order) {
  if (isDelhiveryLocalCodOnly()) return isCodOrder(order);
  return !isLocalCityCourierOnly();
}

/**
 * Business switch: while ON (default), every in-city (Ahmedabad) order - COD or prepaid - is delivered by
 * Delhivery courier. Neither internal captains nor Delhivery Local are used. Set
 * LOCAL_CITY_COURIER_ONLY=false to restore the previous routing (internal for COD, Local for prepaid).
 */
export function isLocalCityCourierOnly() {
  if (isDelhiverySameDay()) return false;
  return String(process.env.LOCAL_CITY_COURIER_ONLY ?? "true").toLowerCase() !== "false";
}

/**
 * Checks if an order qualifies for Ahmedabad Quick Commerce.
 * An order qualifies if both seller and customer are located in Ahmedabad,
 * evaluated via coordinates, city names, or pincodes.
 *
 * @param {string} orderId
 * @param {object|null} orderDoc
 * @returns {Promise<{eligible: boolean, sellerOk: boolean, customerOk: boolean, reason: string}>}
 */
export async function isAhmedabadQuickOrder(orderId, orderDoc = null) {
  let order = orderDoc;
  if (
    !order ||
    !order.address ||
    !order.seller ||
    typeof order.seller === "string" ||
    order.seller.city === undefined
  ) {
    order = await Order.findOne({ orderId })
      .populate("seller", "city state address locality shopName pincode location")
      .select("address seller paymentMode deliveryMode")
      .lean();
  }
  if (!order) {
    return { eligible: false, sellerOk: false, customerOk: false, reason: "Order not found" };
  }

  const config = await getDelhiveryLocalConfig();
  const evaluation = evaluateLocalEligibility({
    seller: order.seller,
    address: order.address,
    config,
  });

  return evaluation;
}

/**
 * Decides whether an order should be routed to internal delivery boys.
 * Rule:
 * - Must qualify for Ahmedabad Quick Commerce (intracity Ahmedabad)
 * - Must be Cash on Delivery (paymentMode === "COD")
 *
 * All prepaid Ahmedabad orders, courier orders, and orders outside Ahmedabad
 * return false (routed to Delhivery).
 *
 * @param {string} orderId
 * @param {object|null} orderDoc
 * @returns {Promise<boolean>}
 */
export async function shouldRouteToInternalDelivery(orderId, orderDoc = null) {
  let order = orderDoc;
  if (!order || !order.paymentMode) {
    order = await Order.findOne({ orderId })
      .populate("seller", "city state address locality shopName pincode location")
      .select("address seller paymentMode deliveryMode")
      .lean();
  }
  if (!order) return false;

  if (isDelhiverySameDay() || isDelhiveryLocalCodOnly()) return false;

  if (isLocalCityCourierOnly()) {
    logger.info(`[codRoutingService] Order #${orderId}: local-city courier-only is ON -> Delhivery courier (no internal captains)`);
    return false;
  }

  const paymentMode = String(order.paymentMode || "").toUpperCase();
  if (paymentMode !== "COD") {
    logger.info(`[codRoutingService] Order #${orderId} paymentMode is ${order.paymentMode} (not COD) -> External / Delhivery routing`);
    return false;
  }

  const { eligible, reason } = await isAhmedabadQuickOrder(orderId, order);
  if (!eligible) {
    logger.info(`[codRoutingService] Order #${orderId} is COD but not Ahmedabad Quick (${reason}) -> Delhivery Courier routing`);
    return false;
  }

  logger.info(`[codRoutingService] Order #${orderId} qualifies for Ahmedabad Quick Commerce COD -> Internal delivery routing`);
  return true;
}
