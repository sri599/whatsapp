require("dotenv").config();

const mongoose = require("mongoose");
const app = require("./src/app");
const connectDatabase = require("./src/config/db");
const { validateEnvironment } = require("./src/config/env");
const User = require("./src/models/User");
const MetaConfig = require("./src/models/MetaConfig");
const Contact = require("./src/models/Contact");
const Conversation = require("./src/models/Conversation");
const SavedContact = require("./src/models/SavedContact");
const PushDevice = require("./src/models/PushDevice");
const Message = require("./src/models/Message");
const { encrypt } = require("./src/utils/secrets");
const { hashPassword } = require("./src/utils/password");
const { closeCache, initializeCache } = require("./src/services/cache.service");
const { initializePushNotifications } = require("./src/services/push-notification.service");
const { consolidateDuplicateConversations } = require("./src/services/conversation.service");

async function initializeAdmin() {
  const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
  let admin = await User.findOne({ email });
  if (!admin) {
    admin = await User.create({
      name: process.env.ADMIN_NAME || "Administrator",
      email,
      passwordHash: await hashPassword(process.env.ADMIN_PASSWORD),
      role: "superadmin"
    });
    console.log("Bootstrap superadmin account created");
  } else if (admin.role === "admin") {
    admin.role = "superadmin";
    await admin.save();
    console.log("Bootstrap administrator upgraded to superadmin");
  } else if (admin.role !== "superadmin") {
    throw new Error("ADMIN_EMAIL belongs to an account that is not a superadmin");
  }

  await User.updateMany(
    { role: "user" },
    { $set: { role: "staff", canViewCustomerPhone: false } }
  );
  const adminIds = await User.find({ role: "admin" }).distinct("_id");
  await User.updateMany(
    { role: "staff", adminId: { $nin: adminIds } },
    { $set: { adminId: null } }
  );
  const unmappedStaffCount = await User.countDocuments({ role: "staff", adminId: null });
  if (unmappedStaffCount > 0) {
    console.warn(
      `${unmappedStaffCount} staff account(s) need an adminId assignment before team access is available`
    );
  }
  await migrateLegacyInbox(admin._id);

  const legacyCredentials = {
    appId: process.env.META_APP_ID,
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
    graphApiVersion: process.env.GRAPH_API_VERSION,
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN,
    appSecret: process.env.META_APP_SECRET,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN
  };
  if (Object.values(legacyCredentials).every(Boolean)) {
    const configExists = await MetaConfig.exists({ ownerId: admin._id });
    if (!configExists) {
      await MetaConfig.create({
        ownerId: admin._id,
        appId: legacyCredentials.appId,
        businessAccountId: legacyCredentials.businessAccountId,
        phoneNumberId: legacyCredentials.phoneNumberId,
        graphApiVersion: legacyCredentials.graphApiVersion.replace(/^v/, ""),
        encryptedSecrets: {
          accessToken: encrypt(legacyCredentials.accessToken),
          appSecret: encrypt(legacyCredentials.appSecret),
          verifyToken: encrypt(legacyCredentials.verifyToken)
        }
      });
      console.log("Legacy WhatsApp environment settings migrated to encrypted storage");
    }
  }
}

async function migrateLegacyInbox(adminId) {
  if (!(await collectionExists(Contact))) {
    await Contact.createCollection();
  }
  if (!(await collectionExists(Conversation))) {
    await Conversation.createCollection();
  }
  if (!(await collectionExists(SavedContact))) {
    await SavedContact.createCollection();
  }
  if (!(await collectionExists(PushDevice))) {
    await PushDevice.createCollection();
  }
  if (!(await collectionExists(Message))) {
    await Message.createCollection();
  }
  const indexes = await Contact.collection.indexes();
  const legacyUniqueIndex = indexes.find(
    (index) => index.unique && index.key?.whatsappUserId === 1 && !index.key.ownerId
  );
  if (legacyUniqueIndex) {
    await Contact.collection.dropIndex(legacyUniqueIndex.name);
  }
  await Contact.updateMany(
    { ownerId: { $exists: false } },
    { $set: { ownerId: adminId } }
  );
  await Conversation.updateMany(
    { ownerId: { $exists: false } },
    { $set: { ownerId: adminId } }
  );
  const mergedConversations = await consolidateDuplicateConversations();
  if (mergedConversations > 0) {
    console.log(`Merged ${mergedConversations} duplicate inbox conversation(s)`);
  }
  await Contact.collection.createIndex({ ownerId: 1, whatsappUserId: 1 }, { unique: true });
  await Promise.all([
    Contact.collection.createIndex({ ownerId: 1, updatedAt: -1, _id: -1 }),
    SavedContact.collection.createIndex({ userId: 1, phoneNumber: 1 }, { unique: true }),
    SavedContact.collection.createIndex({ userId: 1, updatedAt: -1, _id: -1 }),
    SavedContact.collection.createIndex({ phoneNumber: 1 }),
    SavedContact.collection.createIndex({ updatedAt: -1, _id: -1 }),
    PushDevice.collection.createIndex({ token: 1 }, { unique: true }),
    PushDevice.collection.createIndex({ userId: 1, updatedAt: -1 }),
    Conversation.collection.createIndex({ ownerId: 1, updatedAt: -1, _id: -1 }),
    Conversation.collection.createIndex({ ownerId: 1, status: 1, updatedAt: -1, _id: -1 }),
    Conversation.collection.createIndex(
      { ownerId: 1, contactId: 1, whatsappPhoneNumberId: 1 },
      { unique: true, name: "owner_contact_whatsapp_line_unique" }
    ),
    Message.collection.createIndex({ conversationId: 1, createdAt: -1, _id: -1 }),
    User.collection.createIndex({ adminId: 1, role: 1, createdAt: -1, _id: -1 }),
    User.collection.createIndex({ createdAt: -1, _id: -1 })
  ]);
}

async function collectionExists(model) {
  return model.db.db
    .listCollections({ name: model.collection.name }, { nameOnly: true })
    .hasNext();
}

async function startServer() {
  try {
    validateEnvironment();
    initializePushNotifications();
    await connectDatabase();
    await initializeAdmin();
    await initializeCache();

    const PORT = process.env.PORT || 3000;

    const server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      console.log(`Health: http://localhost:${PORT}/health`);
    });
    const shutdown = () => {
      server.close(async () => {
        await Promise.all([mongoose.disconnect(), closeCache()]);
        process.exit(0);
      });
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

startServer();
