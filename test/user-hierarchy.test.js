const test = require("node:test");
const assert = require("node:assert/strict");
const User = require("../src/models/User");
const { createUser } = require("../src/controllers/auth.controller");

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

test("superadmin must select an admin when creating staff", async (t) => {
  const originalCreate = User.create;
  User.create = async () => assert.fail("staff without an admin must not be created");
  t.after(() => {
    User.create = originalCreate;
  });
  const res = responseStub();

  await createUser({
    user: { _id: "665000000000000000000001", role: "superadmin" },
    body: {
      name: "Team member",
      email: "staff@example.com",
      password: "a-secure-password",
      role: "staff"
    }
  }, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /adminId is required/i);
});
