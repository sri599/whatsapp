const mongoose = require("mongoose");
const Contact = require("../models/Contact");
const Conversation = require("../models/Conversation");
const Message = require("../models/Message");
const SavedContact = require("../models/SavedContact");
const User = require("../models/User");

const EXPORT_TYPES = new Set([
  "all",
  "contacts",
  "conversations",
  "messages",
  "saved-contacts",
  "users"
]);
const CSV_COLUMNS = [
  "recordType",
  "id",
  "ownerId",
  "userId",
  "conversationId",
  "contactId",
  "name",
  "email",
  "role",
  "adminId",
  "isActive",
  "phoneNumber",
  "whatsappUserId",
  "profileName",
  "direction",
  "messageType",
  "messageText",
  "mediaId",
  "mediaUrl",
  "status",
  "error",
  "whatsappPhoneNumberId",
  "whatsappTimestamp",
  "lastMessageAt",
  "createdAt",
  "updatedAt"
];

async function exportData(req, res, next) {
  try {
    const type = req.query.type || "all";
    if (!EXPORT_TYPES.has(type)) {
      return res.status(400).json({
        success: false,
        message: "type must be all, contacts, conversations, messages, saved-contacts, or users"
      });
    }

    const scope = await resolveExportScope(req);
    if (scope.error) {
      return res.status(scope.status).json({ success: false, message: scope.error });
    }

    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="whatsapp-${scope.targetId}-${type}.csv"`,
      "Cache-Control": "no-store"
    });
    await writeCsvRow(res, CSV_COLUMNS);

    for (const dataset of type === "all" ? [
      "users",
      "contacts",
      "saved-contacts",
      "conversations",
      "messages"
    ] : [type]) {
      for await (const document of datasetCursor(dataset, scope.ownerIds, scope.accountIds)) {
        await writeCsvRow(res, toCsvRow(dataset, document));
      }
    }
    return res.end();
  } catch (error) {
    if (res.headersSent) {
      console.error("CSV export failed while streaming:", error);
      res.destroy(error);
      return;
    }
    return next(error);
  }
}

async function resolveExportScope(req) {
  const requestedId = req.query.userId || (
    req.user.role === "admin" ? String(req.user._id) : null
  );
  if (!requestedId || !mongoose.Types.ObjectId.isValid(requestedId)) {
    return {
      status: 400,
      error: "userId must identify an admin or staff account"
    };
  }

  const target = await User.findById(requestedId).select("_id role adminId");
  if (!target || !["admin", "staff"].includes(target.role)) {
    return { status: 404, error: "Admin or staff user not found" };
  }
  if (
    req.user.role === "admin" &&
    !(target.role === "admin" && String(target._id) === String(req.user._id)) &&
    !(target.role === "staff" && String(target.adminId) === String(req.user._id))
  ) {
    return { status: 403, error: "Admins can export their own team only" };
  }

  if (target.role === "staff") {
    const teamOwnerId = target.adminId || target._id;
    return {
      targetId: String(target._id),
      ownerIds: [teamOwnerId],
      accountIds: [target._id]
    };
  }
  const staff = await User.find({ role: "staff", adminId: target._id }).select("_id").lean();
  const accountIds = [target._id, ...staff.map((user) => user._id)];
  return {
    targetId: String(target._id),
    ownerIds: accountIds,
    accountIds
  };
}

async function* datasetCursor(dataset, ownerIds, accountIds) {
  let cursor;
  if (dataset === "users") {
    cursor = User.find({ _id: { $in: accountIds } })
      .select("_id name email role adminId isActive createdAt updatedAt")
      .lean()
      .cursor({ batchSize: 500 });
  } else if (dataset === "contacts") {
    cursor = Contact.find({ ownerId: { $in: ownerIds } })
      .select("_id ownerId name profileName phoneNumber whatsappUserId createdAt updatedAt")
      .lean()
      .cursor({ batchSize: 500 });
  } else if (dataset === "saved-contacts") {
    cursor = SavedContact.find({ userId: { $in: accountIds } })
      .select("_id userId name phoneNumber createdAt updatedAt")
      .lean()
      .cursor({ batchSize: 500 });
  } else if (dataset === "conversations") {
    cursor = Conversation.find({ ownerId: { $in: ownerIds } })
      .select("_id ownerId contactId status whatsappPhoneNumberId lastMessageAt createdAt updatedAt")
      .lean()
      .cursor({ batchSize: 500 });
  } else if (dataset === "messages") {
    yield* messageCursor(ownerIds);
    return;
  }

  try {
    for await (const document of cursor) {
      yield document;
    }
  } finally {
    await cursor.close();
  }
}

async function* messageCursor(ownerIds) {
  const conversations = Conversation.find({ ownerId: { $in: ownerIds } })
    .select("_id ownerId")
    .lean()
    .cursor({ batchSize: 500 });
  let conversationIds = [];
  let ownersByConversation = new Map();
  try {
    for await (const conversation of conversations) {
      conversationIds.push(conversation._id);
      ownersByConversation.set(String(conversation._id), conversation.ownerId);
      if (conversationIds.length === 500) {
        yield* messagesForConversations(conversationIds, ownersByConversation);
        conversationIds = [];
        ownersByConversation = new Map();
      }
    }
    if (conversationIds.length) {
      yield* messagesForConversations(conversationIds, ownersByConversation);
    }
  } finally {
    await conversations.close();
  }
}

async function* messagesForConversations(conversationIds, ownersByConversation) {
  const cursor = Message.find({ conversationId: { $in: conversationIds } })
    .select("_id conversationId direction messageType messageText mediaId mediaUrl status error whatsappTimestamp createdAt updatedAt")
    .sort({ createdAt: 1, _id: 1 })
    .lean()
    .cursor({ batchSize: 500 });
  try {
    for await (const message of cursor) {
      yield {
        ...message,
        ownerId: ownersByConversation.get(String(message.conversationId))
      };
    }
  } finally {
    await cursor.close();
  }
}

function toCsvRow(dataset, document) {
  return [
    dataset,
    document._id,
    document.ownerId,
    document.userId,
    document.conversationId,
    document.contactId,
    document.name,
    document.email,
    document.role,
    document.adminId,
    document.isActive,
    document.phoneNumber,
    document.whatsappUserId,
    document.profileName,
    document.direction,
    document.messageType,
    document.messageText,
    document.mediaId,
    document.mediaUrl,
    document.status,
    document.error,
    document.whatsappPhoneNumberId,
    document.whatsappTimestamp,
    document.lastMessageAt,
    document.createdAt,
    document.updatedAt
  ];
}

async function writeCsvRow(res, values) {
  const row = `${values.map(escapeCsv).join(",")}\r\n`;
  if (res.write(row)) return;
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      res.removeListener("drain", onDrain);
      res.removeListener("error", onError);
      res.removeListener("close", onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Export response closed before the CSV was complete"));
    };
    res.once("drain", onDrain);
    res.once("error", onError);
    res.once("close", onClose);
  });
}

function escapeCsv(value) {
  if (value === undefined || value === null) return "";
  let text = value instanceof Date
    ? value.toISOString()
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

module.exports = { exportData };
