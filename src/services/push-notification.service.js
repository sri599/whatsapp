const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getMessaging } = require("firebase-admin/messaging");
const PushDevice = require("../models/PushDevice");
const User = require("../models/User");

const MAX_MULTICAST_SIZE = 500;
let messaging = null;

function initializePushNotifications() {
  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawServiceAccount) {
    console.warn("Firebase push notifications are disabled: FIREBASE_SERVICE_ACCOUNT_JSON is not configured");
    return false;
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(rawServiceAccount);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON must contain valid service-account JSON");
  }
  if (
    !serviceAccount ||
    typeof serviceAccount.project_id !== "string" ||
    typeof serviceAccount.client_email !== "string" ||
    typeof serviceAccount.private_key !== "string"
  ) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing required service-account fields");
  }
  serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");

  const app = getApps().find((instance) => instance.name === "whatsapp-push") ||
    initializeApp({ credential: cert(serviceAccount) }, "whatsapp-push");
  messaging = getMessaging(app);
  return true;
}

function isPushConfigured() {
  return messaging !== null;
}

function notifyUser(userId, notification) {
  return dispatchToUsers([userId], notification);
}

function notifyTeam(ownerId, notification, excludedUserIds = []) {
  return dispatch(notification, async () => {
    const users = await User.find({
      isActive: true,
      $or: [
        { _id: ownerId },
        { role: "staff", adminId: ownerId },
        { role: "superadmin" }
      ]
    }).select("_id").lean();
    return users.map((user) => user._id);
  }, excludedUserIds);
}

function notifyAccountChange(user, action, actorUserId, previousAdminId = null) {
  const ownerIds = new Map();
  if (user.role === "staff" && user.adminId) {
    ownerIds.set(String(user.adminId), user.adminId);
  } else if (user.role === "admin") {
    ownerIds.set(String(user._id), user._id);
  }
  if (previousAdminId) ownerIds.set(String(previousAdminId), previousAdminId);

  return dispatch({
    type: "user_account_changed",
    title: "Team account changed",
    body: `A team account was ${action}.`,
    data: { targetUserId: String(user._id), action }
  }, async () => {
    const teamFilters = [...ownerIds.values()].flatMap((ownerId) => [
      { _id: ownerId },
      { role: "staff", adminId: ownerId }
    ]);
    const users = await User.find({
      isActive: true,
      $or: [{ role: "superadmin" }, ...teamFilters]
    }).select("_id").lean();
    return users.map((member) => member._id);
  }, [actorUserId, user._id]);
}

function notifyTeamEvent(ownerId, type, title, body, data = {}, excludedUserIds = []) {
  return notifyTeam(ownerId, { type, title, body, data }, excludedUserIds);
}

function dispatchToUsers(userIds, notification) {
  return dispatch(notification, async () => userIds);
}

function dispatch(notification, getUserIds, excludedUserIds = []) {
  return Promise.resolve()
    .then(async () => {
      if (!messaging) return;
      const excluded = new Set(excludedUserIds.filter(Boolean).map(String));
      const userIds = [...new Set((await getUserIds()).map(String))]
        .filter((userId) => !excluded.has(userId));
      if (userIds.length === 0) return;

      const devices = await PushDevice.find({
        userId: { $in: userIds },
        enabled: true
      }).select("_id token").lean();
      for (let offset = 0; offset < devices.length; offset += MAX_MULTICAST_SIZE) {
        await sendToDeviceBatch(devices.slice(offset, offset + MAX_MULTICAST_SIZE), notification);
      }
    })
    .catch((error) => {
      console.error("Firebase push notification dispatch failed:", {
        type: notification.type,
        error: error.message
      });
    });
}

async function sendToDeviceBatch(devices, notification) {
  const response = await messaging.sendEachForMulticast({
    tokens: devices.map((device) => device.token),
    notification: { title: notification.title, body: notification.body },
    data: Object.fromEntries(
      Object.entries({ type: notification.type, ...notification.data })
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, String(value)])
    ),
    android: {
      priority: "high",
      notification: { channelId: "whatsapp_messages" }
    },
    apns: { payload: { aps: { sound: "default" } } }
  });

  const invalidDeviceIds = [];
  const errors = new Set();
  response.responses.forEach((result, index) => {
    if (result.success) return;
    const code = result.error?.code || "unknown";
    errors.add(code);
    if (
      code === "messaging/registration-token-not-registered" ||
      code === "messaging/invalid-registration-token"
    ) {
      invalidDeviceIds.push(devices[index]._id);
    }
  });
  if (invalidDeviceIds.length > 0) {
    await PushDevice.deleteMany({ _id: { $in: invalidDeviceIds } });
  }
  if (response.failureCount > 0) {
    console.error("Firebase push delivery had failures:", {
      type: notification.type,
      failureCount: response.failureCount,
      errorCodes: [...errors]
    });
  }
}

module.exports = {
  initializePushNotifications,
  isPushConfigured,
  notifyAccountChange,
  notifyTeamEvent,
  notifyUser
};
