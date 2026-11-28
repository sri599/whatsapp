const express = require("express");
const {
  deletePushDevice,
  listPushDevices,
  registerPushDevice,
  updatePushDevice
} = require("../controllers/push-device.controller");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();

router.get("/api/notifications/devices", requireAuth, listPushDevices);
router.post("/api/notifications/devices", requireAuth, registerPushDevice);
router.patch("/api/notifications/devices/:deviceId", requireAuth, updatePushDevice);
router.delete("/api/notifications/devices/:deviceId", requireAuth, deletePushDevice);

module.exports = router;
