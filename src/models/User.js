const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, required: true },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      required: true,
      unique: true,
      match: /^\S+@\S+\.\S+$/
    },
    passwordHash: { type: String, required: true, select: false },
    role: {
      type: String,
      enum: ["superadmin", "admin", "staff"],
      default: "staff"
    },
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
    canViewCustomerPhone: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
);

userSchema.index({ adminId: 1, role: 1, createdAt: -1, _id: -1 });
userSchema.index({ createdAt: -1, _id: -1 });

module.exports = mongoose.model("User", userSchema);
