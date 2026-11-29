const Conversation = require("../models/Conversation");
const Message = require("../models/Message");

async function findOrCreateConversation(ownerId, contactId, whatsappPhoneNumberId) {
  const filter = { ownerId, contactId, whatsappPhoneNumberId };
  try {
    return await Conversation.findOneAndUpdate(
      filter,
      {
        $setOnInsert: {
          ownerId,
          contactId,
          whatsappPhoneNumberId,
          status: "open"
        }
      },
      { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;

    const conversation = await Conversation.findOne(filter);
    if (!conversation) throw error;
    return conversation;
  }
}

async function consolidateDuplicateConversations() {
  const groups = await Conversation.aggregate([
    {
      $group: {
        _id: {
          ownerId: "$ownerId",
          contactId: "$contactId",
          whatsappPhoneNumberId: "$whatsappPhoneNumberId"
        },
        ids: { $push: "$_id" },
        count: { $sum: 1 }
      }
    },
    { $match: { count: { $gt: 1 } } }
  ]);

  let mergedCount = 0;
  for (const group of groups) {
    const conversations = await Conversation.find({ _id: { $in: group.ids } }).lean();
    if (conversations.length < 2) continue;

    const sortedConversations = conversations.sort(
      (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)
    );
    const primary = sortedConversations.find((conversation) => conversation.status === "open") ||
      sortedConversations[0];
    const duplicateIds = conversations
      .filter((conversation) => String(conversation._id) !== String(primary._id))
      .map((conversation) => conversation._id);
    const lastMessageAt = conversations
      .map((conversation) => conversation.lastMessageAt)
      .filter(Boolean)
      .sort((a, b) => new Date(b) - new Date(a))[0] || null;

    await Message.updateMany(
      { conversationId: { $in: duplicateIds } },
      { $set: { conversationId: primary._id } }
    );
    await Conversation.updateOne(
      { _id: primary._id },
      {
        $set: {
          status: conversations.some((conversation) => conversation.status === "open")
            ? "open"
            : primary.status,
          lastMessageAt,
          updatedAt: conversations
            .map((conversation) => conversation.updatedAt)
            .filter(Boolean)
            .sort((a, b) => new Date(b) - new Date(a))[0] || primary.updatedAt
        }
      },
      { timestamps: false }
    );
    const result = await Conversation.deleteMany({ _id: { $in: duplicateIds } });
    mergedCount += result.deletedCount || 0;
  }
  return mergedCount;
}

module.exports = { consolidateDuplicateConversations, findOrCreateConversation };
