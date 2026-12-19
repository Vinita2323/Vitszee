// Delhivery's pincode list returns a state code; the manifest expects the state name.
const STATE_NAMES = {
  AN: "Andaman and Nicobar Islands", AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam",
  BR: "Bihar", CG: "Chhattisgarh", CH: "Chandigarh", CT: "Chhattisgarh", DD: "Daman and Diu",
  DL: "Delhi", DN: "Dadra and Nagar Haveli", GA: "Goa", GJ: "Gujarat", HP: "Himachal Pradesh",
  HR: "Haryana", JH: "Jharkhand", JK: "Jammu and Kashmir", KA: "Karnataka", KL: "Kerala",
  LA: "Ladakh", LD: "Lakshadweep", MH: "Maharashtra", ML: "Meghalaya", MN: "Manipur",
  MP: "Madhya Pradesh", MZ: "Mizoram", NL: "Nagaland", OD: "Odisha", OR: "Odisha",
  PB: "Punjab", PY: "Puducherry", RJ: "Rajasthan", SK: "Sikkim", TN: "Tamil Nadu",
  TG: "Telangana", TS: "Telangana", TR: "Tripura", UK: "Uttarakhand", UT: "Uttarakhand",
  UP: "Uttar Pradesh", WB: "West Bengal",
};

/**
 * City and state that belong to a pincode, from a Delhivery serviceability entry.
 * The pincode is trusted over the city/state text sent by the app, which can be stale.
 * Returns only the keys Delhivery actually knows.
 */
export function cityStateFromPostal(postal) {
  const city = String(postal?.city || postal?.district || "").trim();
  const code = String(postal?.state_code || "").trim().toUpperCase();
  const state = STATE_NAMES[code];
  return { ...(city ? { city } : {}), ...(state ? { state } : {}) };
}
