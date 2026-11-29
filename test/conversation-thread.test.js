const test = require("node:test");
const assert = require("node:assert/strict");
const Conversation = require("../src/models/Conversation");
const Message = require("../src/models/Message");
const {
  consolidateDuplicateConversations,
  findOrCreateConversation
} = require("../src/services/conversation.service");

test("conversations are reused by owner, contact, and WhatsApp line", async (t) => {
  const originalFindOneAndUpdate = Conversation.findOneAndUpdate;
  let actualFilter;
  let actualUpdate;
  let actualOptions;
  const expected = { _id: "665000000000000000000030", status: "open" };

  Conversation.findOneAndUpdate = async (filter, update, options) => {
    actualFilter = filter;
    actualUpdate = update;
    actualOptions = options;
    return expected;
  };
  t.after(() => {
    Conversation.findOneAndUpdate = originalFindOneAndUpdate;
  });

  const result = await findOrCreateConversation(
    "665000000000000000000001",
    "665000000000000000000002",
    "1143207938880761"
  );

  assert.equal(result, expected);
  assert.deepEqual(actualFilter, {
    ownerId: "665000000000000000000001",
    contactId: "665000000000000000000002",
    whatsappPhoneNumberId: "1143207938880761"
  });
  assert.deepEqual(actualUpdate, {
    $setOnInsert: {
      ownerId: "665000000000000000000001",
      contactId: "665000000000000000000002",
      whatsappPhoneNumberId: "1143207938880761",
      status: "open"
    }
  });
  assert.equal(actualOptions.upsert, true);
});

test("duplicate conversations move their messages into the open thread", async (t) => {
  const originals = {
    aggregate: Conversation.aggregate,
    find: Conversation.find,
    updateOne: Conversation.updateOne,
    deleteMany: Conversation.deleteMany,
    messageUpdateMany: Message.updateMany
  };
  const openId = "665000000000000000000020";
  const closedId = "665000000000000000000021";
  let messageUpdate;
  let conversationUpdate;
  let deletedIds;

  Conversation.aggregate = async () => [{
    ids: [closedId, openId],
    _id: {
      ownerId: "665000000000000000000001",
      contactId: "665000000000000000000002",
      whatsappPhoneNumberId: "1143207938880761"
    }
  }];
  Conversation.find = () => ({
    lean: async () => [
      {
        _id: closedId,
        status: "closed",
        updatedAt: new Date("2026-01-02T00:00:00.000Z"),
        lastMessageAt: new Date("2026-01-02T00:00:00.000Z")
      },
      {
        _id: openId,
        status: "open",
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        lastMessageAt: new Date("2026-01-01T00:00:00.000Z")
      }
    ]
  });
  Message.updateMany = async (filter, update) => {
    messageUpdate = { filter, update };
    return {};
  };
  Conversation.updateOne = async (filter, update, options) => {
    conversationUpdate = { filter, update, options };
    return {};
  };
  Conversation.deleteMany = async (filter) => {
    deletedIds = filter._id.$in;
    return { deletedCount: 1 };
  };
  t.after(() => {
    Conversation.aggregate = originals.aggregate;
    Conversation.find = originals.find;
    Conversation.updateOne = originals.updateOne;
    Conversation.deleteMany = originals.deleteMany;
    Message.updateMany = originals.messageUpdateMany;
  });

  assert.equal(await consolidateDuplicateConversations(), 1);
  assert.deepEqual(messageUpdate.filter, { conversationId: { $in: [closedId] } });
  assert.deepEqual(messageUpdate.update, { $set: { conversationId: openId } });
  assert.equal(String(conversationUpdate.filter._id), openId);
  assert.equal(conversationUpdate.update.$set.status, "open");
  assert.equal(
    conversationUpdate.update.$set.lastMessageAt.toISOString(),
    "2026-01-02T00:00:00.000Z"
  );
  assert.deepEqual(deletedIds, [closedId]);
});
