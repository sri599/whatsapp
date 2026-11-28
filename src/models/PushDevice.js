const mongoose = require("mongoose");

const pushDeviceSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    token: { type: String, required: true, maxlength: 4096 },
    platform: { type: String, enum: ["android", "ios"], required: true },
    enabled: { type: Boolean, default: true },
    lastRegisteredAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

pushDeviceSchema.index({ token: 1 }, { unique: true });
pushDeviceSchema.index({ userId: 1, updatedAt: -1 });

module.exports = mongoose.model("PushDevice", pushDeviceSchema);
