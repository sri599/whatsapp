const test = require("node:test");
const assert = require("node:assert/strict");
const Conversation = require("../src/models/Conversation");
const Message = require("../src/models/Message");
const User = require("../src/models/User");
const { getMessages } = require("../src/controllers/inbox.controller");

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

test("message pages return a stable cursor for loading older messages", async (t) => {
  const originalUserFind = User.find;
  const originalConversationFindOne = Conversation.findOne;
  const originalMessageFind = Message.find;
  const conversationId = "665000000000000000000001";
  const newerId = "665000000000000000000002";
  const olderId = "665000000000000000000003";
  const newerDate = new Date("2026-01-15T10:20:30.000Z");
  const olderDate = new Date("2026-01-15T10:20:29.000Z");
  const filters = [];
  let callCount = 0;

  User.find = () => ({
    select() {
      return this;
    },
    lean: async () => []
  });
  Conversation.findOne = async () => ({ _id: conversationId });
  Message.find = (filter) => {
    filters.push(filter);
    callCount += 1;
    return {
      sort() {
        return this;
      },
      limit() {
        return this;
      },
      lean: async () => callCount === 1
        ? [
            { _id: newerId, createdAt: newerDate, messageText: "new" },
            { _id: olderId, createdAt: olderDate, messageText: "old" }
          ]
        : [{ _id: olderId, createdAt: olderDate, messageText: "old" }]
    };
  };
  t.after(() => {
    User.find = originalUserFind;
    Conversation.findOne = originalConversationFindOne;
    Message.find = originalMessageFind;
  });

  const user = { _id: "665000000000000000000010", role: "admin" };
  const firstPage = responseStub();
  await getMessages({
    user,
    params: { conversationId },
    query: { limit: "1" }
  }, firstPage, (error) => {
    throw error;
  });

  assert.equal(firstPage.body.data[0]._id, newerId);
  assert.equal(typeof firstPage.body.nextCursor, "string");
  const cursor = JSON.parse(Buffer.from(firstPage.body.nextCursor, "base64url").toString("utf8"));
  assert.equal(cursor.id, newerId);

  const secondPage = responseStub();
  await getMessages({
    user,
    params: { conversationId },
    query: { limit: "1", before: firstPage.body.nextCursor }
  }, secondPage, (error) => {
    throw error;
  });

  assert.deepEqual(filters[1].$or[0], { createdAt: { $lt: newerDate } });
  assert.equal(filters[1].$or[1].createdAt.getTime(), newerDate.getTime());
  assert.equal(String(filters[1].$or[1]._id.$lt), newerId);
  assert.equal(secondPage.body.data[0]._id, olderId);
  assert.equal(secondPage.body.nextCursor, null);
});
