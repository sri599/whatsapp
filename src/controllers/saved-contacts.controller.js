const mongoose = require("mongoose");
const SavedContact = require("../models/SavedContact");
const User = require("../models/User");

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

async function listSavedContacts(req, res, next) {
  try {
    const filter = {};
    if (req.query.userId !== undefined) {
      if (!isObjectId(req.query.userId)) {
        return res.status(400).json({ success: false, message: "userId must be a valid user ID" });
      }
      if (req.user.role !== "superadmin" && String(req.query.userId) !== String(req.user._id)) {
        return res.status(403).json({ success: false, message: "You can view your own saved contacts only" });
      }
      filter.userId = req.query.userId;
    } else if (req.user.role !== "superadmin") {
      filter.userId = req.user._id;
    }

    const page = parsePage(req.query.limit, req.query.after);
    if (page.error) {
      return res.status(400).json({ success: false, message: page.error });
    }
    if (page.cursor) addCursorFilter(filter, page.cursor);

    const results = await SavedContact.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .limit(page.limit + 1)
      .lean();
    const hasMore = results.length > page.limit;
    const contacts = results.slice(0, page.limit).map((contact) =>
      presentSavedContact(req.user, contact)
    );
    return res.json({
      success: true,
      data: contacts,
      nextCursor: hasMore ? encodeCursor(contacts[contacts.length - 1]) : null
    });
  } catch (error) {
    return next(error);
  }
}

async function createSavedContact(req, res, next) {
  try {
    const validation = validateFields(req.body, ["name", "phoneNumber", "userId"], true);
    if (validation.error) {
      return res.status(400).json({ success: false, message: validation.error });
    }
    if (req.body.userId !== undefined && req.user.role !== "superadmin") {
      return res.status(403).json({ success: false, message: "Only superadmins can save contacts for another user" });
    }

    const name = validateName(req.body.name);
    const phoneNumber = normalizePhoneNumber(req.body.phoneNumber);
    if (!name) {
      return res.status(400).json({ success: false, message: "name must be between 1 and 100 characters" });
    }
    if (!phoneNumber) {
      return res.status(400).json({
        success: false,
        message: "phoneNumber must be a valid international number with 7 to 15 digits"
      });
    }

    let userId = req.user._id;
    if (req.body.userId !== undefined) {
      if (!isObjectId(req.body.userId)) {
        return res.status(400).json({ success: false, message: "userId must be a valid user ID" });
      }
      const target = await User.findById(req.body.userId).select("role").lean();
      if (!target || !["superadmin", "admin", "staff"].includes(target.role)) {
        return res.status(404).json({ success: false, message: "User not found" });
      }
      userId = req.body.userId;
    }

    const contact = await SavedContact.create({ userId, name, phoneNumber });
    return res.status(201).json({
      success: true,
      data: presentSavedContact(req.user, contact)
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: "This user already has a contact with that phone number" });
    }
    return next(error);
  }
}

async function updateSavedContact(req, res, next) {
  try {
    const validation = validateFields(req.body, ["name", "phoneNumber"], false);
    if (validation.error) {
      return res.status(400).json({ success: false, message: validation.error });
    }
    const contact = await SavedContact.findById(req.params.contactId);
    if (!contact) {
      return res.status(404).json({ success: false, message: "Saved contact not found" });
    }
    if (!canManageContact(req.user, contact)) {
      return res.status(403).json({ success: false, message: "You cannot edit this saved contact" });
    }

    if (req.body.name !== undefined) {
      const name = validateName(req.body.name);
      if (!name) {
        return res.status(400).json({ success: false, message: "name must be between 1 and 100 characters" });
      }
      contact.name = name;
    }
    if (req.body.phoneNumber !== undefined) {
      const phoneNumber = normalizePhoneNumber(req.body.phoneNumber);
      if (!phoneNumber) {
        return res.status(400).json({
          success: false,
          message: "phoneNumber must be a valid international number with 7 to 15 digits"
        });
      }
      contact.phoneNumber = phoneNumber;
    }

    await contact.save();
    return res.json({
      success: true,
      data: presentSavedContact(req.user, contact)
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: "This user already has a contact with that phone number" });
    }
    return next(error);
  }
}

async function deleteSavedContact(req, res, next) {
  try {
    const contact = await SavedContact.findById(req.params.contactId);
    if (!contact) {
      return res.status(404).json({ success: false, message: "Saved contact not found" });
    }
    if (!canManageContact(req.user, contact)) {
      return res.status(403).json({ success: false, message: "You cannot delete this saved contact" });
    }
    await SavedContact.findByIdAndDelete(contact._id);
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

function validateFields(body, allowedFields, requireAll) {
  const keys = Object.keys(body);
  const unknown = keys.find((key) => !allowedFields.includes(key));
  if (unknown) return { error: `${unknown} is not an allowed field` };
  if (requireAll && (!keys.includes("name") || !keys.includes("phoneNumber"))) {
    return { error: "name and phoneNumber are required" };
  }
  if (!requireAll && keys.length === 0) {
    return { error: "At least one of name or phoneNumber is required" };
  }
  return {};
}

function validateName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length >= 1 && name.length <= 100 ? name : null;
}

function normalizePhoneNumber(value) {
  if (typeof value !== "string" || value.length > 30) return null;
  const trimmed = value.trim();
  if (!/^\+?[0-9().\-\s]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

function isObjectId(value) {
  return typeof value === "string" && mongoose.Types.ObjectId.isValid(value);
}

function canManageContact(user, contact) {
  return user.role === "superadmin" || String(contact.userId) === String(user._id);
}

function presentSavedContact(user, contact) {
  const result = typeof contact.toObject === "function" ? contact.toObject() : { ...contact };
  if (user.role === "staff" && !user.canViewCustomerPhone) {
    result.phoneNumber = null;
  }
  return result;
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

module.exports = {
  createSavedContact,
  deleteSavedContact,
  listSavedContacts,
  updateSavedContact
};
