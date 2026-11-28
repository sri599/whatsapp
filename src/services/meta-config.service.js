const MetaConfig = require("../models/MetaConfig");
const { decrypt, encrypt, safeEqual } = require("../utils/secrets");
const { verifyMetaSignature } = require("../utils/signature");
const { deleteKeys, getOrLoad } = require("./cache.service");

const secretFields = ["accessToken", "appSecret", "verifyToken"];
const ACTIVE_CONFIGS_CACHE_KEY = "meta-config:active";
const requiredFields = [
  "appId",
  "businessAccountId",
  "phoneNumberId",
  "graphApiVersion",
  ...secretFields
];

function toCredentials(config) {
  return {
    ownerId: config.ownerId,
    appId: config.appId,
    businessAccountId: config.businessAccountId,
    phoneNumberId: config.phoneNumberId,
    graphApiVersion: config.graphApiVersion,
    accessToken: decrypt(config.encryptedSecrets.accessToken),
    appSecret: decrypt(config.encryptedSecrets.appSecret),
    verifyToken: decrypt(config.encryptedSecrets.verifyToken)
  };
}

function publicConfig(config) {
  return {
    appId: config.appId,
    businessAccountId: config.businessAccountId,
    phoneNumberId: config.phoneNumberId,
    graphApiVersion: config.graphApiVersion,
    isActive: config.isActive,
    credentialsConfigured: true,
    updatedAt: config.updatedAt
  };
}

async function saveConfig(ownerId, input) {
  const existing = await MetaConfig.findOne({ ownerId });
  const source = input || {};
  const values = { ...source };
  if (source.isActive !== undefined && typeof source.isActive !== "boolean") {
    throw new Error("isActive must be a boolean");
  }

  for (const field of requiredFields) {
    if (!values[field] && existing && secretFields.includes(field)) {
      values[field] = decrypt(existing.encryptedSecrets[field]);
    }
    if (typeof values[field] !== "string" || !values[field].trim()) {
      throw new Error(`${field} is required`);
    }
    values[field] = values[field].trim();
  }
  if (!/^\d+\.\d+$/.test(values.graphApiVersion.replace(/^v/, ""))) {
    throw new Error("graphApiVersion must use the format v23.0");
  }

  const update = {
    appId: values.appId,
    businessAccountId: values.businessAccountId,
    phoneNumberId: values.phoneNumberId,
    graphApiVersion: values.graphApiVersion.replace(/^v/, ""),
    encryptedSecrets: {
      accessToken: encrypt(values.accessToken),
      appSecret: encrypt(values.appSecret),
      verifyToken: encrypt(values.verifyToken)
    },
    isActive: source.isActive === undefined ? true : Boolean(source.isActive)
  };

  const config = await MetaConfig.findOneAndUpdate(
    { ownerId },
    { $set: update },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
  );
  await invalidateConfigCache(ownerId, [existing?.phoneNumberId, config.phoneNumberId]);
  return config;
}

async function findConfigByOwnerId(ownerId) {
  return getOrLoad(`meta-config:owner:${ownerId}`, () =>
    MetaConfig.findOne({ ownerId }).lean()
  );
}

async function findActiveConfigByPhoneNumberId(phoneNumberId) {
  const config = await getOrLoad(`meta-config:phone:${phoneNumberId}`, () =>
    MetaConfig.findOne({ isActive: true, phoneNumberId }).lean()
  );
  return config ? toCredentials(config) : null;
}

async function findWebhookConfig(verifyToken) {
  const configs = await getActiveConfigs();
  for (const config of configs) {
    const credentials = toCredentials(config);
    if (safeEqual(credentials.verifyToken, verifyToken)) {
      return credentials;
    }
  }
  return null;
}

async function verifyWebhookSignature(rawBody, signature) {
  if (!rawBody || !signature) {
    return false;
  }

  const configs = await getActiveConfigs();
  for (const config of configs) {
    const credentials = toCredentials(config);
    if (verifyMetaSignature(rawBody, signature, credentials.appSecret)) {
      return true;
    }
  }
  return false;
}

async function getActiveConfigs() {
  return getOrLoad(ACTIVE_CONFIGS_CACHE_KEY, () =>
    MetaConfig.find({ isActive: true }).lean()
  );
}

async function invalidateConfigCache(ownerId, phoneNumberIds = []) {
  const keys = [
    `meta-config:owner:${ownerId}`,
    ACTIVE_CONFIGS_CACHE_KEY,
    ...phoneNumberIds.filter(Boolean).map((id) => `meta-config:phone:${id}`)
  ];
  await deleteKeys([...new Set(keys)]);
}

module.exports = {
  findConfigByOwnerId,
  findActiveConfigByPhoneNumberId,
  findWebhookConfig,
  invalidateConfigCache,
  publicConfig,
  saveConfig,
  toCredentials,
  verifyWebhookSignature
};
