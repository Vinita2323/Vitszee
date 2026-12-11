const PINCODE = /\b[1-9]\d{5}\b/;

/**
 * City, state and pincode of a delivery address, read from that address only.
 * Never from the browsing location, which may be a different city.
 * City/state come from the "..., City, State 382470" shape; the server also
 * derives them from the pincode, so leaving them blank here is safe.
 */
export const deliveryLocationFields = (address = {}) => {
  const text = String(address.address || "");
  const pincode =
    [text, address.pincode, address.city, address.landmark]
      .map((value) => String(value || "").match(PINCODE)?.[0])
      .find(Boolean) || "";
  const match = text.match(/(?:^|,)\s*([^,\d]+?)\s*,\s*([^,\d]+?)\s+[1-9]\d{5}\b/);
  return { city: match?.[1] || "", state: match?.[2] || "", pincode };
};
