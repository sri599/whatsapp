const PushDevice = require("../models/PushDevice");
const pushNotifications = require("../services/push-notification.service");

const DEVICE_FIELDS = "_id platform enabled lastRegisteredAt createdAt updatedAt";

async function listPushDevices(req, res, next) {
  try {
    const devices = await PushDevice.find({ userId: req.user._id })
      .select(DEVICE_FIELDS)
      .sort({ updatedAt: -1, _id: -1 })
      .lean();
    return res.json({ success: true, data: devices });
  } catch (error) {
    return next(error);
  }
}

async function registerPushDevice(req, res, next) {
  try {
    const allowedFields = ["token", "platform", "enabled"];
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? req.body
      : {};
    const unknownField = Object.keys(body).find((key) => !allowedFields.includes(key));
    if (unknownField) {
      return res.status(400).json({ success: false, message: `${unknownField} is not an allowed field` });
    }
    const { token, platform, enabled } = body;
    if (
      typeof token !== "string" ||
      token.trim().length === 0 ||
      token.length > 4096 ||
      /\s/.test(token)
    ) {
      return res.status(400).json({ success: false, message: "token must be a non-empty FCM token" });
    }
    if (!["android", "ios"].includes(platform)) {
      return res.status(400).json({ success: false, message: "platform must be android or ios" });
    }
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ success: false, message: "enabled must be a boolean" });
    }
    if (enabled && !pushNotifications.isPushConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Firebase push notifications are not configured on the server"
      });
    }

    const changes = {
      $set: {
        userId: req.user._id,
        platform,
        enabled,
        lastRegisteredAt: new Date()
      }
    };
    let device;
    try {
      device = await PushDevice.findOneAndUpdate(
        { token },
        changes,
        { new: true, upsert: true, runValidators: true }
      ).select(DEVICE_FIELDS);
    } catch (error) {
      if (error.code !== 11000) throw error;
      device = await PushDevice.findOneAndUpdate(
        { token },
        changes,
        { new: true, runValidators: true }
      ).select(DEVICE_FIELDS);
    }
    return res.status(201).json({ success: true, data: device });
  } catch (error) {
    return next(error);
  }
}

async function updatePushDevice(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? req.body
      : {};
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== "enabled" || typeof body.enabled !== "boolean") {
      return res.status(400).json({ success: false, message: "enabled must be the only field and must be a boolean" });
    }
    if (body.enabled && !pushNotifications.isPushConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Firebase push notifications are not configured on the server"
      });
    }

    const device = await PushDevice.findOneAndUpdate(
      { _id: req.params.deviceId, userId: req.user._id },
      { $set: { enabled: body.enabled } },
      { new: true, runValidators: true }
    ).select(DEVICE_FIELDS);
    if (!device) {
      return res.status(404).json({ success: false, message: "Push device not found" });
    }
    return res.json({ success: true, data: device });
  } catch (error) {
    return next(error);
  }
}

async function deletePushDevice(req, res, next) {
  try {
    const device = await PushDevice.findOneAndDelete({
      _id: req.params.deviceId,
      userId: req.user._id
    }).select("_id");
    if (!device) {
      return res.status(404).json({ success: false, message: "Push device not found" });
    }
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  deletePushDevice,
  listPushDevices,
  registerPushDevice,
  updatePushDevice
};
