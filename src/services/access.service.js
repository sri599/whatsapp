const User = require("../models/User");

function teamOwnerId(user) {
  if (user.role === "staff") {
    return user.adminId || user._id;
  }
  return user._id;
}

async function teamOwnerIds(user) {
  if (user.role === "superadmin") return null;

  const ownerId = teamOwnerId(user);
  const staff = await User.find({ role: "staff", adminId: ownerId }).select("_id").lean();
  return [ownerId, ...staff.map((member) => member._id)];
}

module.exports = { teamOwnerId, teamOwnerIds };
