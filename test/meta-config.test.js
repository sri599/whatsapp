const test = require("node:test");
const assert = require("node:assert/strict");
const MetaConfig = require("../src/models/MetaConfig");
const { decrypt, encrypt } = require("../src/utils/secrets");
const { saveConfig } = require("../src/services/meta-config.service");

test("updating WhatsApp settings without secret properties retains stored credentials", async (t) => {
  const originalKey = process.env.APP_ENCRYPTION_KEY;
  const originalFindOne = MetaConfig.findOne;
  const originalFindOneAndUpdate = MetaConfig.findOneAndUpdate;
  process.env.APP_ENCRYPTION_KEY = "test-encryption-key-with-at-least-32-characters";
  const existing = {
    ownerId: "665000000000000000000001",
    appId: "old-app",
    businessAccountId: "old-business",
    phoneNumberId: "old-phone",
    graphApiVersion: "23.0",
    encryptedSecrets: {
      accessToken: encrypt("existing-access-token"),
      appSecret: encrypt("existing-app-secret"),
      verifyToken: encrypt("existing-verify-token")
    },
    isActive: true
  };
  let update;
  MetaConfig.findOne = async () => existing;
  MetaConfig.findOneAndUpdate = async (filter, changes) => {
    update = changes.$set;
    return { ...existing, ...update };
  };
  t.after(() => {
    if (originalKey === undefined) {
      delete process.env.APP_ENCRYPTION_KEY;
    } else {
      process.env.APP_ENCRYPTION_KEY = originalKey;
    }
    MetaConfig.findOne = originalFindOne;
    MetaConfig.findOneAndUpdate = originalFindOneAndUpdate;
  });

  await saveConfig(existing.ownerId, {
    appId: "new-app",
    businessAccountId: "new-business",
    phoneNumberId: "new-phone",
    graphApiVersion: "v23.0"
  });

  assert.equal(decrypt(update.encryptedSecrets.accessToken), "existing-access-token");
  assert.equal(decrypt(update.encryptedSecrets.appSecret), "existing-app-secret");
  assert.equal(decrypt(update.encryptedSecrets.verifyToken), "existing-verify-token");
});
