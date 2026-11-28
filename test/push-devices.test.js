const test = require("node:test");
const assert = require("node:assert/strict");
const PushDevice = require("../src/models/PushDevice");
const pushNotifications = require("../src/services/push-notification.service");
const {
  deletePushDevice,
  registerPushDevice,
  updatePushDevice
} = require("../src/controllers/push-device.controller");

function responseStub() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test("registers an FCM token for the current user without returning the token", async (t) => {
  const originalFindOneAndUpdate = PushDevice.findOneAndUpdate;
  const originalIsPushConfigured = pushNotifications.isPushConfigured;
  const userId = "665000000000000000000001";
  const device = {
    _id: "665000000000000000000002",
    platform: "android",
    enabled: true
  };
  let filter;
  let update;
  let selectedFields;

  pushNotifications.isPushConfigured = () => true;
  PushDevice.findOneAndUpdate = (query, changes) => {
    filter = query;
    update = changes;
    return {
      select(fields) {
        selectedFields = fields;
        return Promise.resolve(device);
      }
    };
  };
  t.after(() => {
    PushDevice.findOneAndUpdate = originalFindOneAndUpdate;
    pushNotifications.isPushConfigured = originalIsPushConfigured;
  });

  const res = responseStub();
  await registerPushDevice({
    user: { _id: userId },
    body: { token: "firebase-token-123", platform: "android", enabled: true }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 201);
  assert.deepEqual(filter, { token: "firebase-token-123" });
  assert.equal(String(update.$set.userId), userId);
  assert.equal(update.$set.enabled, true);
  assert.equal(res.body.data.token, undefined);
  assert.equal(selectedFields.includes("token"), false);
});

test("disables a device even when Firebase is not configured and scopes it to its owner", async (t) => {
  const originalFindOneAndUpdate = PushDevice.findOneAndUpdate;
  const originalIsPushConfigured = pushNotifications.isPushConfigured;
  let filter;
  let update;
  pushNotifications.isPushConfigured = () => false;
  PushDevice.findOneAndUpdate = (query, changes) => {
    filter = query;
    update = changes;
    return { select: async () => ({ _id: query._id, enabled: false }) };
  };
  t.after(() => {
    PushDevice.findOneAndUpdate = originalFindOneAndUpdate;
    pushNotifications.isPushConfigured = originalIsPushConfigured;
  });

  const res = responseStub();
  await updatePushDevice({
    user: { _id: "665000000000000000000001" },
    params: { deviceId: "665000000000000000000002" },
    body: { enabled: false }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(filter, {
    _id: "665000000000000000000002",
    userId: "665000000000000000000001"
  });
  assert.deepEqual(update, { $set: { enabled: false } });
});

test("requires Firebase configuration before enabling a device", async (t) => {
  const originalIsPushConfigured = pushNotifications.isPushConfigured;
  const originalFindOneAndUpdate = PushDevice.findOneAndUpdate;
  let databaseCalls = 0;
  pushNotifications.isPushConfigured = () => false;
  PushDevice.findOneAndUpdate = () => {
    databaseCalls += 1;
  };
  t.after(() => {
    pushNotifications.isPushConfigured = originalIsPushConfigured;
    PushDevice.findOneAndUpdate = originalFindOneAndUpdate;
  });

  const res = responseStub();
  await updatePushDevice({
    user: { _id: "665000000000000000000001" },
    params: { deviceId: "665000000000000000000002" },
    body: { enabled: true }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 503);
  assert.equal(databaseCalls, 0);
});

test("rejects malformed registration data", async () => {
  const res = responseStub();
  await registerPushDevice({
    user: { _id: "665000000000000000000001" },
    body: { token: "token", platform: "windows", enabled: true }
  }, res, (error) => {
    throw error;
  });
  assert.equal(res.statusCode, 400);
});

test("returns a validation error when a device request has no JSON object body", async () => {
  const registerResponse = responseStub();
  await registerPushDevice({
    user: { _id: "665000000000000000000001" },
    body: undefined
  }, registerResponse, (error) => {
    throw error;
  });
  assert.equal(registerResponse.statusCode, 400);

  const updateResponse = responseStub();
  await updatePushDevice({
    user: { _id: "665000000000000000000001" },
    params: { deviceId: "665000000000000000000002" },
    body: undefined
  }, updateResponse, (error) => {
    throw error;
  });
  assert.equal(updateResponse.statusCode, 400);
});

test("a user cannot delete another user's push device", async (t) => {
  const originalFindOneAndDelete = PushDevice.findOneAndDelete;
  let filter;
  PushDevice.findOneAndDelete = (query) => {
    filter = query;
    return { select: async () => null };
  };
  t.after(() => {
    PushDevice.findOneAndDelete = originalFindOneAndDelete;
  });

  const res = responseStub();
  await deletePushDevice({
    user: { _id: "665000000000000000000001" },
    params: { deviceId: "665000000000000000000002" }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 404);
  assert.deepEqual(filter, {
    _id: "665000000000000000000002",
    userId: "665000000000000000000001"
  });
});
