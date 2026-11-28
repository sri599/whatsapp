const MetaConfig = require("../models/MetaConfig");
const User = require("../models/User");
const {
  findConfigByOwnerId,
  invalidateConfigCache,
  publicConfig,
  saveConfig
} = require("../services/meta-config.service");
const { teamOwnerId } = require("../services/access.service");
const { notifyTeamEvent } = require("../services/push-notification.service");

async function configOwnerId(req, requestedUserId) {
  if (req.user.role === "staff") {
    if (req.method !== "GET") return { error: "Staff cannot change shared WhatsApp settings" };
    return { ownerId: teamOwnerId(req.user) };
  }
  if (req.user.role === "admin") {
    if (requestedUserId) return { error: "Admins can manage their own shared WhatsApp settings only" };
    return { ownerId: req.user._id };
  }

  const targetId = requestedUserId || req.user._id;
  const target = await User.findById(targetId).select("role adminId");
  if (!target) return { error: "User not found", status: 404 };
  return {
    ownerId: target.role === "staff" ? teamOwnerId(target) : target._id
  };
}

async function getConfig(req, res, next) {
  try {
    if (req.user.role === "superadmin" && !req.query.userId) {
      const configs = await MetaConfig.find().sort({ updatedAt: -1 });
      return res.json({
        success: true,
        data: configs.map((config) => ({
          ownerId: config.ownerId,
          ...publicConfig(config)
        }))
      });
    }

    const target = await configOwnerId(req, req.query.userId);
    if (target.error) {
      return res.status(target.status || 403).json({ success: false, message: target.error });
    }
    const config = await findConfigByOwnerId(target.ownerId);
    return res.json({ success: true, data: config ? publicConfig(config) : null });
  } catch (error) {
    return next(error);
  }
}

async function putConfig(req, res, next) {
  try {
    const target = await configOwnerId(req, req.body.userId);
    if (target.error) {
      return res.status(target.status || 403).json({ success: false, message: target.error });
    }

    const config = await saveConfig(target.ownerId, req.body);
    void notifyTeamEvent(
      target.ownerId,
      "whatsapp_settings_changed",
      "WhatsApp settings changed",
      "The team's WhatsApp settings were updated.",
      { ownerId: String(target.ownerId) },
      [req.user._id]
    );
    return res.json({ success: true, data: publicConfig(config) });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "That WhatsApp phone number is already configured for another account"
      });
    }
    if (
      error.message.endsWith("is required") ||
      error.message === "isActive must be a boolean" ||
      error.message.startsWith("graphApiVersion")
    ) {
      return res.status(400).json({ success: false, message: error.message });
    }
    return next(error);
  }
}

async function deactivateConfig(req, res, next) {
  try {
    const target = await configOwnerId(req, req.body.userId);
    if (target.error) {
      return res.status(target.status || 403).json({ success: false, message: target.error });
    }
    const config = await MetaConfig.findOneAndUpdate(
      { ownerId: target.ownerId },
      { $set: { isActive: false } },
      { new: true }
    );
    if (!config) {
      return res.status(404).json({ success: false, message: "WhatsApp settings not found" });
    }
    await invalidateConfigCache(config.ownerId, [config.phoneNumberId]);
    void notifyTeamEvent(
      config.ownerId,
      "whatsapp_settings_changed",
      "WhatsApp settings changed",
      "The team's WhatsApp settings were deactivated.",
      { ownerId: String(config.ownerId), active: "false" },
      [req.user._id]
    );
    return res.json({ success: true, data: publicConfig(config) });
  } catch (error) {
    return next(error);
  }
}

module.exports = { deactivateConfig, getConfig, putConfig };
