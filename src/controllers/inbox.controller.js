const mongoose = require("mongoose");
const Contact = require("../models/Contact");
const Conversation = require("../models/Conversation");
const Message = require("../models/Message");
const SavedContact = require("../models/SavedContact");
const { teamOwnerIds } = require("../services/access.service");
const { notifyTeamEvent } = require("../services/push-notification.service");

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

async function ownerFilter(req) {
  const ownerIds = await teamOwnerIds(req.user);
  return ownerIds ? { ownerId: { $in: ownerIds } } : {};
}

function canViewPhoneNumber(user) {
  return user.role !== "staff" || user.canViewCustomerPhone;
}

async function listContacts(req, res, next) {
  try {
    const filter = await ownerFilter(req);
    const search = String(req.query.search || "").trim();
    if (search.length > 100) {
      return res.status(400).json({ success: false, message: "search must not exceed 100 characters" });
    }
    if (search) {
      const terms = [
        { name: new RegExp(escapeRegex(search), "i") },
        { profileName: new RegExp(escapeRegex(search), "i") }
      ];
      if (canViewPhoneNumber(req.user)) {
        terms.push({ phoneNumber: new RegExp(escapeRegex(search), "i") });
      }
      filter.$or = terms;
    }

    const page = parsePage(req.query.limit, req.query.after);
    if (page.error) {
      return res.status(400).json({ success: false, message: page.error });
    }
    if (page.cursor) addCursorFilter(filter, page.cursor);

    const results = await Contact.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .limit(page.limit + 1)
      .lean();
    const hasMore = results.length > page.limit;
    const contacts = results.slice(0, page.limit);
    if (!canViewPhoneNumber(req.user)) {
      for (const contact of contacts) {
        contact.phoneNumber = null;
        contact.whatsappUserId = null;
      }
    }
    return res.json({
      success: true,
      data: contacts,
      nextCursor: hasMore ? encodeCursor(contacts[contacts.length - 1]) : null
    });
  } catch (error) {
    return next(error);
  }
}

async function listConversations(req, res, next) {
  try {
    const filter = await ownerFilter(req);
    if (req.query.status && ["open", "closed"].includes(req.query.status)) {
      filter.status = req.query.status;
    }

    const page = parsePage(req.query.limit, req.query.after);
    if (page.error) {
      return res.status(400).json({ success: false, message: page.error });
    }
    if (page.cursor) addCursorFilter(filter, page.cursor);

    const results = await Conversation.find(filter)
      .populate("contactId")
      .sort({ updatedAt: -1, _id: -1 })
      .limit(page.limit + 1)
      .lean();
    const hasMore = results.length > page.limit;
    const conversations = results.slice(0, page.limit);
    await applySavedContactNames(req.user, conversations);
    if (!canViewPhoneNumber(req.user)) {
      for (const conversation of conversations) {
        if (conversation.contactId) {
          conversation.contactId.phoneNumber = null;
          conversation.contactId.whatsappUserId = null;
        }
      }
    }
    return res.json({
      success: true,
      data: conversations,
      nextCursor: hasMore ? encodeCursor(conversations[conversations.length - 1]) : null
    });
  } catch (error) {
    return next(error);
  }
}

async function getMessages(req, res, next) {
  try {
    const conversation = await Conversation.findOne({
      _id: req.params.conversationId,
      ...(await ownerFilter(req))
    });
    if (!conversation) {
      return res.status(404).json({ success: false, message: "Conversation not found" });
    }

    const limit = parseMessageLimit(req.query.limit);
    if (limit.error) {
      return res.status(400).json({ success: false, message: limit.error });
    }
    const before = req.query.before ? parseMessageCursor(req.query.before) : null;
    if (req.query.before && !before) {
      return res.status(400).json({
        success: false,
        message: "before must be a valid date or message pagination cursor"
      });
    }
    const filter = { conversationId: conversation._id };
    if (before instanceof Date) {
      filter.createdAt = { $lt: before };
    } else if (before) {
      filter.$or = [
        { createdAt: { $lt: before.createdAt } },
        { createdAt: before.createdAt, _id: { $lt: before.id } }
      ];
    }
    const results = await Message.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit.value + 1)
      .lean();
    const hasMore = results.length > limit.value;
    const page = results.slice(0, limit.value);
    return res.json({
      success: true,
      data: page.reverse(),
      nextCursor: hasMore ? encodeMessageCursor(page[0]) : null
    });
  } catch (error) {
    return next(error);
  }
}

async function updateConversation(req, res, next) {
  try {
    if (!["open", "closed"].includes(req.body.status)) {
      return res.status(400).json({ success: false, message: "status must be open or closed" });
    }
    const filter = {
      _id: req.params.conversationId,
      ...(await ownerFilter(req))
    };
    const existing = await Conversation.findOne(filter).select("status");
    if (!existing) {
      return res.status(404).json({ success: false, message: "Conversation not found" });
    }
    const conversation = await Conversation.findOneAndUpdate(
      filter,
      { $set: { status: req.body.status } },
      { new: true }
    );
    if (!conversation) {
      return res.status(404).json({ success: false, message: "Conversation not found" });
    }
    if (existing.status !== conversation.status) {
      void notifyTeamEvent(
        conversation.ownerId,
        "conversation_status_changed",
        "Conversation status changed",
        `A conversation was marked ${conversation.status}.`,
        { conversationId: String(conversation._id), status: conversation.status },
        [req.user._id]
      );
    }
    return res.json({ success: true, data: conversation });
  } catch (error) {
    return next(error);
  }
}

async function applySavedContactNames(user, conversations) {
  const phoneNumbers = new Set();
  for (const conversation of conversations) {
    const contact = conversation.contactId;
    if (!contact) continue;
    const phoneNumber = normalizePhoneIdentifier(contact.whatsappUserId || contact.phoneNumber);
    if (phoneNumber) phoneNumbers.add(phoneNumber);
  }
  if (phoneNumbers.size === 0) return;

  const filter = { phoneNumber: { $in: [...phoneNumbers] } };
  if (user.role !== "superadmin") {
    filter.userId = { $in: await teamOwnerIds(user) };
  }
  const savedContacts = await SavedContact.find(filter)
    .sort({ updatedAt: -1, _id: -1 })
    .lean();
  const contactsByPhone = new Map();
  for (const contact of savedContacts) {
    const phoneNumber = normalizePhoneIdentifier(contact.phoneNumber);
    if (!phoneNumber) continue;
    if (!contactsByPhone.has(phoneNumber)) contactsByPhone.set(phoneNumber, []);
    contactsByPhone.get(phoneNumber).push(contact);
  }

  for (const conversation of conversations) {
    const contact = conversation.contactId;
    if (!contact) continue;
    const phoneNumber = normalizePhoneIdentifier(contact.whatsappUserId || contact.phoneNumber);
    const matches = phoneNumber ? contactsByPhone.get(phoneNumber) : null;
    if (!matches?.length) continue;
    const savedContact = matches.find((entry) => String(entry.userId) === String(user._id)) ||
      matches.find((entry) => String(entry.userId) === String(conversation.ownerId)) ||
      matches[0];
    contact.name = savedContact.name;
    conversation.savedContact = { _id: savedContact._id, name: savedContact.name };
  }
}

function normalizePhoneIdentifier(value) {
  if (typeof value !== "string") return null;
  const digits = value.replace(/\D/g, "");
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

function parsePage(rawLimit, rawCursor) {
  const limit = rawLimit === undefined ? DEFAULT_PAGE_SIZE : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    return { error: `limit must be an integer between 1 and ${MAX_PAGE_SIZE}` };
  }
  const cursor = rawCursor ? decodeCursor(rawCursor) : null;
  if (rawCursor && !cursor) return { error: "after must be a valid pagination cursor" };
  return { limit, cursor };
}

function parseMessageLimit(rawLimit) {
  if (rawLimit === undefined) return { value: 50 };
  const value = Number(rawLimit);
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return { error: "limit must be an integer between 1 and 100" };
  }
  return { value };
}

function parseMessageCursor(value) {
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) return date;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    const createdAt = new Date(parsed.createdAt);
    if (
      Number.isNaN(createdAt.getTime()) ||
      typeof parsed.id !== "string" ||
      !mongoose.Types.ObjectId.isValid(parsed.id)
    ) {
      return null;
    }
    return { createdAt, id: new mongoose.Types.ObjectId(parsed.id) };
  } catch {
    return null;
  }
}

function encodeMessageCursor(message) {
  return Buffer.from(JSON.stringify({
    createdAt: message.createdAt,
    id: String(message._id)
  })).toString("base64url");
}

function addCursorFilter(filter, cursor) {
  filter.$and = [
    ...(filter.$and || []),
    {
      $or: [
        { updatedAt: { $lt: cursor.updatedAt } },
        { updatedAt: cursor.updatedAt, _id: { $lt: cursor.id } }
      ]
    }
  ];
}

function encodeCursor(document) {
  return Buffer.from(JSON.stringify({
    updatedAt: document.updatedAt,
    id: String(document._id)
  })).toString("base64url");
}

function decodeCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    const updatedAt = new Date(parsed.updatedAt);
    if (
      Number.isNaN(updatedAt.getTime()) ||
      typeof parsed.id !== "string" ||
      !mongoose.Types.ObjectId.isValid(parsed.id)
    ) {
      return null;
    }
    return { updatedAt, id: new mongoose.Types.ObjectId(parsed.id) };
  } catch {
    return null;
  }
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

module.exports = { getMessages, listContacts, listConversations, updateConversation };
