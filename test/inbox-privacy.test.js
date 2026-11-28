const test = require("node:test");
const assert = require("node:assert/strict");
const Contact = require("../src/models/Contact");
const Conversation = require("../src/models/Conversation");
const SavedContact = require("../src/models/SavedContact");
const User = require("../src/models/User");
const { listContacts, listConversations } = require("../src/controllers/inbox.controller");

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
    lean() {
      return Promise.resolve(result);
    }
  };
}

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

function stubTeamLookup(t) {
  const originalFind = User.find;
  User.find = () => ({
    select() {
      return this;
    },
    lean: async () => []
  });
  t.after(() => {
    User.find = originalFind;
  });
}

test("staff without phone access cannot see or search contact phone identifiers", async (t) => {
  stubTeamLookup(t);
  const originalFind = Contact.find;
  let queryFilter;
  Contact.find = (filter) => {
    queryFilter = filter;
    return queryStub([{
      _id: "665000000000000000000001",
      updatedAt: new Date("2026-01-15T10:20:30.000Z"),
      phoneNumber: "15551234567",
      whatsappUserId: "15551234567",
      name: "Customer"
    }]);
  };
  t.after(() => {
    Contact.find = originalFind;
  });

  const res = responseStub();
  await listContacts({
    user: { _id: "665000000000000000000010", role: "staff", adminId: "665000000000000000000020" },
    query: { search: "customer" }
  }, res, (error) => {
    throw error;
  });

  assert.equal(queryFilter.$or.some((term) => "phoneNumber" in term), false);
  assert.equal(res.body.data[0].phoneNumber, null);
  assert.equal(res.body.data[0].whatsappUserId, null);
});

test("staff without phone access cannot see numbers in populated conversations", async (t) => {
  stubTeamLookup(t);
  const originalFind = Conversation.find;
  const originalSavedContactFind = SavedContact.find;
  SavedContact.find = () => queryStub([]);
  Conversation.find = () => queryStub([{
    _id: "665000000000000000000002",
    updatedAt: new Date("2026-01-15T10:20:30.000Z"),
    contactId: {
      phoneNumber: "15551234567",
      whatsappUserId: "15551234567",
      profileName: "Customer"
    }
  }]);
  t.after(() => {
    Conversation.find = originalFind;
    SavedContact.find = originalSavedContactFind;
  });

  const res = responseStub();
  await listConversations({
    user: { _id: "665000000000000000000010", role: "staff", adminId: "665000000000000000000020" },
    query: {}
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.body.data[0].contactId.phoneNumber, null);
  assert.equal(res.body.data[0].contactId.whatsappUserId, null);
});

test("staff with phone access retains contact phone fields", async (t) => {
  stubTeamLookup(t);
  const originalFind = Contact.find;
  Contact.find = () => queryStub([{
    _id: "665000000000000000000001",
    updatedAt: new Date("2026-01-15T10:20:30.000Z"),
    phoneNumber: "15551234567",
    whatsappUserId: "15551234567"
  }]);
  t.after(() => {
    Contact.find = originalFind;
  });

  const res = responseStub();
  await listContacts({
    user: {
      _id: "665000000000000000000010",
      role: "staff",
      adminId: "665000000000000000000020",
      canViewCustomerPhone: true
    },
    query: { search: "15551234567" }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.body.data[0].phoneNumber, "15551234567");
  assert.equal(res.body.data[0].whatsappUserId, "15551234567");
});

test("inbox endpoints return a bounded page and a continuation cursor", async (t) => {
  stubTeamLookup(t);
  const originalFind = Contact.find;
  let requestedLimit;
  Contact.find = () => ({
    sort() {
      return this;
    },
    limit(value) {
      requestedLimit = value;
      return this;
    },
    lean: async () => [
      {
        _id: "665000000000000000000001",
        updatedAt: new Date("2026-01-15T10:20:30.000Z"),
        name: "First"
      },
      {
        _id: "665000000000000000000002",
        updatedAt: new Date("2026-01-15T10:20:29.000Z"),
        name: "Second"
      }
    ]
  });
  t.after(() => {
    Contact.find = originalFind;
  });

  const res = responseStub();
  await listContacts({
    user: { _id: "665000000000000000000010", role: "admin" },
    query: { limit: "1" }
  }, res, (error) => {
    throw error;
  });

  assert.equal(requestedLimit, 2);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].name, "First");
  assert.equal(typeof res.body.nextCursor, "string");
});
