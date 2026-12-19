import mongoose from "mongoose";

// One document per Delhivery warehouse. The unique _id makes claiming it atomic, so two
// processes cannot send a pickup request for the same warehouse at the same time.
const delhiveryPickupSlotSchema = new mongoose.Schema(
  {
    _id: String, // "<environment>:<warehouse>"
    state: { type: String, enum: ["REQUESTING", "OPEN", "CLOSED"] },
    lockedUntil: Date,
    pickupRequestId: String,
    pickupDate: String,
    requestedAt: Date,
    shipmentIds: [mongoose.Schema.Types.ObjectId],
  },
  { versionKey: false }
);

export default mongoose.model("DelhiveryPickupSlot", delhiveryPickupSlotSchema);
