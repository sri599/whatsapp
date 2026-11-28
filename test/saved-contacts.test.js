const test = require("node:test");
const assert = require("node:assert/strict");
const SavedContact = require("../src/models/SavedContact");
const User = require("../src/models/User");
const {
  createSavedContact,
  listSavedContacts,
  updateSavedContact
} = require("../src/controllers/saved-contacts.controller");
const { listConversations } = require("../src/controllers/inbox.controller");
const Conversation = require("../src/models/Conversation");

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

function queryStub(result) {
  return {
    populate() {
      return this;
    },
    sort() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => result
  };
}

test("saved contacts validate and normalize an international phone number", async (t) => {
  const originalCreate = SavedContact.create;
  let created;
  SavedContact.create = async (input) => {
    created = input;
    return input;
  };
  t.after(() => {
    SavedContact.create = originalCreate;
  });

  const res = responseStub();
  await createSavedContact({
    user: { _id: "665000000000000000000001", role: "staff" },
    body: { name: "  Alex  ", phoneNumber: "+1 (415) 555-2671" }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 201);
  assert.deepEqual(created, {
    userId: "665000000000000000000001",
    name: "Alex",
    phoneNumber: "14155552671"
  });
  assert.equal(res.body.data.phoneNumber, null);
});

test("saved contact creation rejects invalid numbers and unauthorized user targeting", async (t) => {
  const originalCreate = SavedContact.create;
  let createCalls = 0;
  SavedContact.create = async () => {
    createCalls += 1;
  };
  t.after(() => {
    SavedContact.create = originalCreate;
  });

  const user = { _id: "665000000000000000000001", role: "staff" };
  const invalidNumber = responseStub();
  await createSavedContact({ user, body: { name: "Alex", phoneNumber: "555-ABCD" } }, invalidNumber, (error) => {
    throw error;
  });
  assert.equal(invalidNumber.statusCode, 400);

  const otherUser = responseStub();
  await createSavedContact({
    user,
    body: { name: "Alex", phoneNumber: "14155552671", userId: "665000000000000000000002" }
  }, otherUser, (error) => {
    throw error;
  });
  assert.equal(otherUser.statusCode, 403);
  assert.equal(createCalls, 0);
});

test("superadmin can save and edit a contact for another user", async (t) => {
  const originalCreate = SavedContact.create;
  const originalFindById = SavedContact.findById;
  const originalUserFindById = User.findById;
  const targetUserId = "665000000000000000000002";
  let created;
  let saved = false;
  SavedContact.create = async (input) => {
    created = input;
    return input;
  };
  User.findById = () => ({
    select() {
      return this;
    },
    lean: async () => ({ role: "staff" })
  });
  const contact = {
    _id: "665000000000000000000003",
    userId: targetUserId,
    name: "Alex",
    phoneNumber: "14155552671",
    async save() {
      saved = true;
    }
  };
  SavedContact.findById = async () => contact;
  t.after(() => {
    SavedContact.create = originalCreate;
    SavedContact.findById = originalFindById;
    User.findById = originalUserFindById;
  });

  const superadmin = { _id: "665000000000000000000001", role: "superadmin" };
  const createRes = responseStub();
  await createSavedContact({
    user: superadmin,
    body: { name: "Alex", phoneNumber: "14155552671", userId: targetUserId }
  }, createRes, (error) => {
    throw error;
  });
  assert.equal(createRes.statusCode, 201);
  assert.equal(created.userId, targetUserId);

  const updateRes = responseStub();
  await updateSavedContact({
    user: superadmin,
    params: { contactId: contact._id },
    body: { name: "Alex Rivera" }
  }, updateRes, (error) => {
    throw error;
  });
  assert.equal(updateRes.statusCode, 200);
  assert.equal(contact.name, "Alex Rivera");
  assert.equal(saved, true);
});

test("superadmin can list all saved contacts with cursor pagination", async (t) => {
  const originalFind = SavedContact.find;
  const updatedAt = new Date("2026-01-15T10:20:30.000Z");
  let filter;
  let requestedLimit;
  SavedContact.find = (query) => {
    filter = query;
    return {
      sort() {
        return this;
      },
      limit(value) {
        requestedLimit = value;
        return this;
      },
      lean: async () => [
        { _id: "665000000000000000000001", updatedAt, name: "First" },
        { _id: "665000000000000000000002", updatedAt, name: "Second" }
      ]
    };
  };
  t.after(() => {
    SavedContact.find = originalFind;
  });

  const res = responseStub();
  await listSavedContacts({
    user: { _id: "665000000000000000000003", role: "superadmin" },
    query: { limit: "1" }
  }, res, (error) => {
    throw error;
  });

  assert.deepEqual(filter, {});
  assert.equal(requestedLimit, 2);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.nextCursor, Buffer.from(JSON.stringify({
    updatedAt,
    id: "665000000000000000000001"
  })).toString("base64url"));
});

test("staff without phone access cannot see saved-contact numbers", async (t) => {
  const originalFind = SavedContact.find;
  SavedContact.find = () => queryStub([{
    _id: "665000000000000000000001",
    userId: "665000000000000000000002",
    name: "Alex",
    phoneNumber: "14155552671"
  }]);
  t.after(() => {
    SavedContact.find = originalFind;
  });

  const res = responseStub();
  await listSavedContacts({
    user: { _id: "665000000000000000000002", role: "staff", canViewCustomerPhone: false },
    query: {}
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.body.data[0].name, "Alex");
  assert.equal(res.body.data[0].phoneNumber, null);
});

test("staff cannot edit another user's saved contact", async (t) => {
  const originalFindById = SavedContact.findById;
  SavedContact.findById = async () => ({
    userId: "665000000000000000000002",
    save: async () => assert.fail("unauthorized edit must not save")
  });
  t.after(() => {
    SavedContact.findById = originalFindById;
  });

  const res = responseStub();
  await updateSavedContact({
    user: { _id: "665000000000000000000001", role: "staff" },
    params: { contactId: "665000000000000000000003" },
    body: { name: "Changed" }
  }, res, (error) => {
    throw error;
  });
  assert.equal(res.statusCode, 403);
});

test("conversation uses a saved team contact name when the number matches", async (t) => {
  const originalUserFind = User.find;
  const originalConversationFind = Conversation.find;
  const originalSavedContactFind = SavedContact.find;
  const staffId = "665000000000000000000001";
  const adminId = "665000000000000000000002";
  let savedContactFilter;

  User.find = () => ({
    select() {
      return this;
    },
    lean: async () => [{ _id: staffId }]
  });
  Conversation.find = () => queryStub([{
    _id: "665000000000000000000003",
    ownerId: adminId,
    updatedAt: new Date("2026-01-15T10:20:30.000Z"),
    contactId: {
      phoneNumber: "14155552671",
      whatsappUserId: "14155552671",
      name: "WhatsApp profile"
    }
  }]);
  SavedContact.find = (filter) => {
    savedContactFilter = filter;
    return queryStub([{
      _id: "665000000000000000000004",
      userId: staffId,
      phoneNumber: "14155552671",
      name: "Alex"
    }]);
  };
  t.after(() => {
    User.find = originalUserFind;
    Conversation.find = originalConversationFind;
    SavedContact.find = originalSavedContactFind;
  });

  const res = responseStub();
  await listConversations({
    user: { _id: staffId, role: "staff", adminId },
    query: {}
  }, res, (error) => {
    throw error;
  });

  assert.deepEqual(savedContactFilter.userId.$in, [adminId, staffId]);
  assert.equal(res.body.data[0].contactId.name, "Alex");
  assert.deepEqual(res.body.data[0].savedContact, {
    _id: "665000000000000000000004",
    name: "Alex"
  });
  assert.equal(res.body.data[0].contactId.phoneNumber, null);
});

test("superadmin saved contact names apply across admin conversations", async (t) => {
  const originalConversationFind = Conversation.find;
  const originalSavedContactFind = SavedContact.find;
  Conversation.find = () => queryStub([{
    _id: "665000000000000000000003",
    ownerId: "665000000000000000000010",
    updatedAt: new Date("2026-01-15T10:20:30.000Z"),
    contactId: {
      phoneNumber: "14155552671",
      whatsappUserId: "14155552671",
      name: "WhatsApp profile"
    }
  }]);
  SavedContact.find = () => queryStub([{
    _id: "665000000000000000000004",
    userId: "665000000000000000000001",
    phoneNumber: "14155552671",
    name: "Global alias"
  }]);
  t.after(() => {
    Conversation.find = originalConversationFind;
    SavedContact.find = originalSavedContactFind;
  });

  const res = responseStub();
  await listConversations({
    user: { _id: "665000000000000000000001", role: "superadmin" },
    query: {}
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.body.data[0].contactId.name, "Global alias");
});
