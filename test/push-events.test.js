const test = require("node:test");
const assert = require("node:assert/strict");
const Contact = require("../src/models/Contact");
const Conversation = require("../src/models/Conversation");
const Message = require("../src/models/Message");
const User = require("../src/models/User");
const pushNotifications = require("../src/services/push-notification.service");

const notifications = [];
pushNotifications.notifyTeamEvent = (...args) => {
  notifications.push(args);
};
const {
  processIncomingMessage,
  processMessageStatus
} = require("../src/controllers/whatsapp.controller");
const { updateConversation } = require("../src/controllers/inbox.controller");

test("notifies the team once after storing a new incoming message", async (t) => {
  const originals = {
    contactFindOneAndUpdate: Contact.findOneAndUpdate,
    conversationFindOne: Conversation.findOne,
    conversationCreate: Conversation.create,
    conversationFindByIdAndUpdate: Conversation.findByIdAndUpdate,
    messageCreate: Message.create
  };
  notifications.length = 0;
  Contact.findOneAndUpdate = async () => ({ _id: "665000000000000000000001" });
  Conversation.findOne = async () => null;
  Conversation.create = async () => ({ _id: "665000000000000000000002" });
  Message.create = async () => ({ _id: "665000000000000000000003" });
  Conversation.findByIdAndUpdate = async () => ({});
  t.after(() => {
    Contact.findOneAndUpdate = originals.contactFindOneAndUpdate;
    Conversation.findOne = originals.conversationFindOne;
    Conversation.create = originals.conversationCreate;
    Conversation.findByIdAndUpdate = originals.conversationFindByIdAndUpdate;
    Message.create = originals.messageCreate;
  });

  await processIncomingMessage({
    from: "14155552671",
    id: "wamid.incoming-1",
    type: "text",
    timestamp: "1790000000",
    text: { body: "private message text" }
  }, { contacts: [] }, {
    ownerId: "665000000000000000000010",
    phoneNumberId: "phone-number-id"
  });

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][0], "665000000000000000000010");
  assert.equal(notifications[0][1], "incoming_message");
  assert.deepEqual(notifications[0][4], {
    conversationId: "665000000000000000000002",
    messageId: "wamid.incoming-1"
  });
  assert.equal(JSON.stringify(notifications[0]).includes("private message text"), false);
});

test("does not notify again when Meta retries a duplicate incoming message", async (t) => {
  const originalContactFindOneAndUpdate = Contact.findOneAndUpdate;
  const originalConversationFindOne = Conversation.findOne;
  const originalMessageCreate = Message.create;
  const originalConversationUpdate = Conversation.findByIdAndUpdate;
  notifications.length = 0;
  Contact.findOneAndUpdate = async () => ({ _id: "665000000000000000000001" });
  Conversation.findOne = async () => ({ _id: "665000000000000000000002" });
  Message.create = async () => {
    const error = new Error("Duplicate message");
    error.code = 11000;
    throw error;
  };
  Conversation.findByIdAndUpdate = async () => {
    assert.fail("duplicate messages must not update or notify");
  };
  t.after(() => {
    Contact.findOneAndUpdate = originalContactFindOneAndUpdate;
    Conversation.findOne = originalConversationFindOne;
    Message.create = originalMessageCreate;
    Conversation.findByIdAndUpdate = originalConversationUpdate;
  });

  await processIncomingMessage({
    from: "14155552671",
    id: "wamid.duplicate",
    type: "text",
    text: { body: "duplicate" }
  }, { contacts: [] }, { ownerId: "665000000000000000000010" });

  assert.equal(notifications.length, 0);
});

test("notifies the team for a failed outbound delivery status", async (t) => {
  const originalMessageUpdate = Message.findOneAndUpdate;
  const originalConversationFindById = Conversation.findById;
  let updateFilter;
  notifications.length = 0;
  Message.findOneAndUpdate = async (filter) => {
    updateFilter = filter;
    return {
    _id: "665000000000000000000003",
    conversationId: "665000000000000000000002"
    };
  };
  Conversation.findById = () => ({
    select() {
      return this;
    },
    lean: async () => ({
      _id: "665000000000000000000002",
      ownerId: "665000000000000000000010"
    })
  });
  t.after(() => {
    Message.findOneAndUpdate = originalMessageUpdate;
    Conversation.findById = originalConversationFindById;
  });

  await processMessageStatus({ id: "wamid.outgoing-1", status: "failed" });

  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][0], "665000000000000000000010");
  assert.equal(notifications[0][1], "outbound_delivery_failed");
  assert.deepEqual(updateFilter.status, { $ne: "failed" });
});

test("does not repeat a notification for a duplicate failed delivery status", async (t) => {
  const originalMessageUpdate = Message.findOneAndUpdate;
  const originalConversationFindById = Conversation.findById;
  notifications.length = 0;
  Message.findOneAndUpdate = async (filter) => {
    assert.deepEqual(filter.status, { $ne: "failed" });
    return null;
  };
  Conversation.findById = () => {
    assert.fail("duplicate failed status must not load a conversation");
  };
  t.after(() => {
    Message.findOneAndUpdate = originalMessageUpdate;
    Conversation.findById = originalConversationFindById;
  });

  await processMessageStatus({ id: "wamid.outgoing-1", status: "failed" });

  assert.equal(notifications.length, 0);
});

test("notifies teammates after a conversation status actually changes", async (t) => {
  const originalFindOne = Conversation.findOne;
  const originalFindOneAndUpdate = Conversation.findOneAndUpdate;
  const originalUserFind = User.find;
  const ownerId = "665000000000000000000010";
  const actorId = "665000000000000000000011";
  notifications.length = 0;
  Conversation.findOne = () => ({
    select: async () => ({ status: "open" })
  });
  Conversation.findOneAndUpdate = async () => ({
    _id: "665000000000000000000012",
    ownerId,
    status: "closed"
  });
  User.find = () => ({
    select() {
      return this;
    },
    lean: async () => []
  });
  t.after(() => {
    Conversation.findOne = originalFindOne;
    Conversation.findOneAndUpdate = originalFindOneAndUpdate;
    User.find = originalUserFind;
  });

  const res = {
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
  await updateConversation({
    user: { _id: actorId, role: "admin" },
    params: { conversationId: "665000000000000000000012" },
    body: { status: "closed" }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 200);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][0], ownerId);
  assert.equal(notifications[0][1], "conversation_status_changed");
  assert.deepEqual(notifications[0][5], [actorId]);
});
