const test = require("node:test");
const assert = require("node:assert/strict");
const Contact = require("../src/models/Contact");
const User = require("../src/models/User");
const { exportData } = require("../src/controllers/export.controller");

function cursorStub(documents) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* documents;
    },
    async close() {}
  };
}

function responseStub() {
  return {
    headers: {},
    output: "",
    set(headers) {
      this.headers = headers;
      return this;
    },
    write(chunk) {
      this.output += chunk;
      return true;
    },
    end() {
      this.ended = true;
    },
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

test("admin CSV export streams only the admin and their staff records", async (t) => {
  const originalFind = User.find;
  const originalFindById = User.findById;
  const adminId = "665000000000000000000001";
  const staffId = "665000000000000000000002";
  User.findById = () => ({
    select() {
      return Promise.resolve({ _id: adminId, role: "admin", adminId: null });
    }
  });
  User.find = (filter) => {
    if (filter.role === "staff") {
      return {
        select() {
          return this;
        },
        lean: async () => [{ _id: staffId }]
      };
    }
    return {
      select() {
        return this;
      },
      lean() {
        return this;
      },
      cursor() {
        return cursorStub([
          {
            _id: adminId,
            name: "Team admin",
            email: "admin@example.com",
            role: "admin",
            isActive: true
          },
          {
            _id: staffId,
            name: "Team staff",
            email: "staff@example.com",
            role: "staff",
            adminId
          }
        ]);
      }
    };
  };
  t.after(() => {
    User.find = originalFind;
    User.findById = originalFindById;
  });

  const res = responseStub();
  await exportData({
    user: { _id: adminId, role: "admin" },
    query: { type: "users" }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.ended, true);
  assert.match(res.headers["Content-Disposition"], /whatsapp-.*-users\.csv/);
  assert.match(res.output, /Team admin/);
  assert.match(res.output, /Team staff/);
  assert.doesNotMatch(res.output, /passwordHash/);
});

test("staff-targeted export includes their team's shared WhatsApp contacts", async (t) => {
  const originalFind = Contact.find;
  const originalFindById = User.findById;
  const adminId = "665000000000000000000001";
  const staffId = "665000000000000000000002";
  let contactFilter;
  User.findById = () => ({
    select() {
      return Promise.resolve({ _id: staffId, role: "staff", adminId });
    }
  });
  Contact.find = (filter) => {
    contactFilter = filter;
    return {
      select() {
        return this;
      },
      lean() {
        return this;
      },
      cursor() {
        return cursorStub([]);
      }
    };
  };
  t.after(() => {
    Contact.find = originalFind;
    User.findById = originalFindById;
  });

  const res = responseStub();
  await exportData({
    user: { _id: "665000000000000000000010", role: "superadmin" },
    query: { userId: staffId, type: "contacts" }
  }, res, (error) => {
    throw error;
  });

  assert.deepEqual(contactFilter.ownerId.$in, [adminId]);
  assert.equal(res.ended, true);
});
