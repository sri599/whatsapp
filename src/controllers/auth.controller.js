const crypto = require("crypto");
const Session = require("../models/Session");
const User = require("../models/User");
const MetaConfig = require("../models/MetaConfig");
const { hashToken } = require("../middleware/auth");
const { hashPassword, verifyPassword } = require("../utils/password");
const { invalidateConfigCache } = require("../services/meta-config.service");
const { notifyAccountChange } = require("../services/push-notification.service");

const SESSION_DAYS = 7;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

async function login(req, res, next) {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = req.body.password;
    const user = await User.findOne({ email }).select("+passwordHash");

    if (
      typeof password !== "string" ||
      !user ||
      !user.isActive ||
      !(await verifyPassword(password, user.passwordHash))
    ) {
      return res.status(401).json({ success: false, message: "Invalid email or password" });
    }

    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
    await Session.create({ userId: user._id, tokenHash: hashToken(token), expiresAt });

    return res.json({
      success: true,
      data: { token, expiresAt, user: userSummary(user) }
    });
  } catch (error) {
    return next(error);
  }
}

async function logout(req, res, next) {
  try {
    await Session.findByIdAndDelete(req.sessionId);
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

function me(req, res) {
  return res.json({ success: true, data: userSummary(req.user) });
}

function userSummary(user) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    adminId: user.adminId || null,
    canViewCustomerPhone: user.canViewCustomerPhone,
    isActive: user.isActive
  };
}

async function createUser(req, res, next) {
  try {
    const { name, email, password } = req.body;
    const role = req.body.role || (req.user.role === "superadmin" ? "admin" : "staff");
    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof email !== "string" ||
      !/^\S+@\S+\.\S+$/.test(email.trim()) ||
      typeof password !== "string" ||
      password.length < 10
    ) {
      return res.status(400).json({
        success: false,
        message: "name, email, and a password of at least 10 characters are required"
      });
    }
    if (!["admin", "staff"].includes(role)) {
      return res.status(400).json({ success: false, message: "role must be admin or staff" });
    }
    if (req.user.role === "admin" && role !== "staff") {
      return res.status(403).json({ success: false, message: "Admins can create staff only" });
    }

    let adminId = null;
    if (role === "staff") {
      adminId = req.user.role === "admin" ? req.user._id : req.body.adminId;
      if (!adminId) {
        return res.status(400).json({
          success: false,
          message: "adminId is required when a superadmin creates staff"
        });
      }
      const owner = await User.findById(adminId).select("role isActive");
      if (!owner || !owner.isActive || owner.role !== "admin") {
        return res.status(400).json({
          success: false,
          message: "adminId must identify an active admin"
        });
      }
    }

    const user = await User.create({
      name: String(name).trim(),
      email: String(email).trim().toLowerCase(),
      passwordHash: await hashPassword(password),
      role,
      adminId
    });
    void notifyAccountChange(user, "created", req.user._id);
    return res.status(201).json({ success: true, data: userSummary(user) });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: "Email is already registered" });
    }
    return next(error);
  }
}

async function listUsers(req, res, next) {
  try {
    const filter = req.user.role === "superadmin"
      ? {}
      : { role: "staff", adminId: req.user._id };
    if (req.query.role !== undefined) {
      if (!["admin", "staff"].includes(req.query.role)) {
        return res.status(400).json({ success: false, message: "role must be admin or staff" });
      }
      filter.role = req.query.role;
    }
    if (req.query.adminId !== undefined) {
      if (req.user.role !== "superadmin") {
        return res.status(403).json({ success: false, message: "Only superadmins can filter by adminId" });
      }
      if (!isObjectId(req.query.adminId)) {
        return res.status(400).json({ success: false, message: "adminId must be a valid user ID" });
      }
      const admin = await User.findOne({ _id: req.query.adminId, role: "admin" }).select("_id");
      if (!admin) {
        return res.status(404).json({ success: false, message: "Admin not found" });
      }
      filter.adminId = admin._id;
    }

    const page = parseUserPage(req.query.limit, req.query.after);
    if (page.error) {
      return res.status(400).json({ success: false, message: page.error });
    }
    if (page.cursor) {
      filter.$or = [
        { createdAt: { $lt: page.cursor.createdAt } },
        { createdAt: page.cursor.createdAt, _id: { $lt: page.cursor.id } }
      ];
    }
    const users = await User.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(page.limit + 1)
      .lean();
    const hasMore = users.length > page.limit;
    const data = users.slice(0, page.limit);
    return res.json({
      success: true,
      data: data.map(userSummary),
      nextCursor: hasMore ? encodeUserCursor(data[data.length - 1]) : null
    });
  } catch (error) {
    return next(error);
  }
}

async function updateUser(req, res, next) {
  try {
    const { role, isActive, name, password, canViewCustomerPhone, adminId } = req.body;
    if (role !== undefined && !["admin", "staff"].includes(role)) {
      return res.status(400).json({ success: false, message: "role must be admin or staff" });
    }
    if (password !== undefined && (typeof password !== "string" || password.length < 10)) {
      return res.status(400).json({
        success: false,
        message: "password must be at least 10 characters"
      });
    }
    if (isActive !== undefined && typeof isActive !== "boolean") {
      return res.status(400).json({ success: false, message: "isActive must be a boolean" });
    }
    if (name !== undefined && (typeof name !== "string" || !name.trim())) {
      return res.status(400).json({ success: false, message: "name must not be empty" });
    }
    if (canViewCustomerPhone !== undefined && typeof canViewCustomerPhone !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "canViewCustomerPhone must be a boolean"
      });
    }
    if (req.user.role !== "superadmin" && (role !== undefined || adminId !== undefined)) {
      return res.status(403).json({ success: false, message: "Only superadmins can change roles" });
    }
    const user = await User.findById(req.params.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    if (
      req.user.role === "admin" &&
      (user.role !== "staff" || String(user.adminId) !== String(req.user._id))
    ) {
      return res.status(403).json({ success: false, message: "You can manage your own staff only" });
    }
    if (
      canViewCustomerPhone !== undefined &&
      user.role !== "staff" &&
      role !== "staff"
    ) {
      return res.status(400).json({
        success: false,
        message: "canViewCustomerPhone applies to staff accounts only"
      });
    }
    if (
      req.user.role === "superadmin" &&
      user.role === "admin" &&
      role === "staff" &&
      await User.exists({ role: "staff", adminId: user._id })
    ) {
      return res.status(409).json({
        success: false,
        message: "Reassign this admin's staff before changing the admin to staff"
      });
    }
    if (
      String(user._id) === String(req.user._id) &&
      (isActive === false || (role !== undefined && role !== user.role))
    ) {
      return res.status(400).json({
        success: false,
        message: "You cannot deactivate or change your own role"
      });
    }
    if (
      user.role === "superadmin" &&
      user.isActive &&
      (role !== undefined || isActive === false) &&
      (await User.countDocuments({ role: "superadmin", isActive: true })) <= 1
    ) {
      return res.status(409).json({
        success: false,
        message: "At least one active superadmin must remain"
      });
    }

    const update = {};
    if (role !== undefined) update.role = role;
    if (isActive !== undefined) update.isActive = Boolean(isActive);
    if (name !== undefined) update.name = String(name).trim();
    if (password !== undefined) update.passwordHash = await hashPassword(password);
    if (canViewCustomerPhone !== undefined) {
      update.canViewCustomerPhone = canViewCustomerPhone;
    } else if (role === "admin") {
      update.canViewCustomerPhone = false;
    } else if (role === "staff" && user.role !== "staff") {
      update.canViewCustomerPhone = false;
    }
    if (adminId !== undefined) {
      if (user.role !== "staff" && role !== "staff") {
        return res.status(400).json({ success: false, message: "adminId applies to staff accounts only" });
      }
      const owner = await User.findById(adminId).select("role isActive");
      if (!owner || !owner.isActive || owner.role !== "admin") {
        return res.status(400).json({
          success: false,
          message: "adminId must identify an active admin"
        });
      }
      update.adminId = owner._id;
    } else if (role === "admin") {
      update.adminId = null;
    } else if (role === "staff" && user.role !== "staff") {
      return res.status(400).json({
        success: false,
        message: "adminId is required when assigning a user to staff"
      });
    }
    if (Object.keys(update).length === 0) {
      return res.status(400).json({ success: false, message: "At least one field is required" });
    }

    const previousAdminId = user.role === "staff" ? user.adminId : null;
    const previousPhoneNumberId = await MetaConfig.findOne({ ownerId: user._id })
      .select("phoneNumberId")
      .lean();
    const updatedUser = await User.findByIdAndUpdate(req.params.userId, update, {
      new: true,
      runValidators: true
    });
    if (isActive === false || password !== undefined || role !== undefined) {
      await Session.deleteMany({ userId: updatedUser._id });
    }
    if (isActive === false) {
      await MetaConfig.updateOne({ ownerId: updatedUser._id }, { $set: { isActive: false } });
      await invalidateConfigCache(updatedUser._id, [previousPhoneNumberId?.phoneNumberId]);
    }
    void notifyAccountChange(updatedUser, "updated", req.user._id, previousAdminId);
    return res.json({ success: true, data: userSummary(updatedUser) });
  } catch (error) {
    return next(error);
  }
}

function isObjectId(value) {
  return typeof value === "string" && /^[a-f\d]{24}$/i.test(value);
}

function parseUserPage(rawLimit, rawCursor) {
  const limit = rawLimit === undefined ? DEFAULT_PAGE_SIZE : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    return { error: `limit must be an integer between 1 and ${MAX_PAGE_SIZE}` };
  }
  const cursor = rawCursor ? decodeUserCursor(rawCursor) : null;
  if (rawCursor && !cursor) return { error: "after must be a valid pagination cursor" };
  return { limit, cursor };
}

function encodeUserCursor(user) {
  return Buffer.from(JSON.stringify({
    createdAt: user.createdAt,
    id: String(user._id)
  })).toString("base64url");
}

function decodeUserCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    const createdAt = new Date(parsed.createdAt);
    if (
      Number.isNaN(createdAt.getTime()) ||
      typeof parsed.id !== "string" ||
      !isObjectId(parsed.id)
    ) {
      return null;
    }
    return { createdAt, id: parsed.id };
  } catch {
    return null;
  }
}

module.exports = { createUser, listUsers, login, logout, me, updateUser };
