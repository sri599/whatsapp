const mongoose = require("mongoose");

const savedContactSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    phoneNumber: {
      type: String,
      required: true,
      match: /^[1-9]\d{6,14}$/
    }
  },
  { timestamps: true }
);

savedContactSchema.index({ userId: 1, phoneNumber: 1 }, { unique: true });
savedContactSchema.index({ userId: 1, updatedAt: -1, _id: -1 });
savedContactSchema.index({ phoneNumber: 1 });
savedContactSchema.index({ updatedAt: -1, _id: -1 });

module.exports = mongoose.model("SavedContact", savedContactSchema);
