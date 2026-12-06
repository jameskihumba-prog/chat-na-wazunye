const test = require("node:test");
const assert = require("node:assert/strict");

const { getInitialApprovalStatus } = require("../account-approval");
const { requireAdmin } = require("../admin");

test("new teacher and learner accounts remain pending when auto-approval is OFF", () => {
  assert.equal(getInitialApprovalStatus("teacher@example.com", false), "pending");
  assert.equal(getInitialApprovalStatus("learner@example.com", false), "pending");
});

test("new teacher and learner accounts are approved when auto-approval is ON", () => {
  assert.equal(getInitialApprovalStatus("teacher@example.com", true), "approved");
  assert.equal(getInitialApprovalStatus("learner@example.com", true), "approved");
});

test("the special owner account is approved even when auto-approval is OFF", () => {
  assert.equal(getInitialApprovalStatus("jameskihumba@gmail.com", false), "approved");
  assert.equal(getInitialApprovalStatus("  JAMESKIHUMBA@GMAIL.COM  ", false), "approved");
});

test("auto-approval accepts only the boolean true setting", () => {
  assert.equal(getInitialApprovalStatus("teacher@example.com", "true"), "pending");
  assert.equal(getInitialApprovalStatus("teacher@example.com", 1), "pending");
  assert.equal(getInitialApprovalStatus("teacher@example.com", null), "pending");
});

function runAdminGuard(session, adminEmails) {
  const previous = process.env.ADMIN_EMAILS;
  if (adminEmails === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = adminEmails;

  const response = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let nextCalled = false;
  try {
    requireAdmin({ session }, response, () => { nextCalled = true; });
  } finally {
    if (previous === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = previous;
  }
  return { response, nextCalled };
}

test("admin guard allows an email listed in ADMIN_EMAILS (case-insensitive)", () => {
  const result = runAdminGuard(
    { user: { email: "ADMIN@example.com" } },
    "admin@example.com,other@example.com"
  );
  assert.equal(result.nextCalled, true);
  assert.equal(result.response.statusCode, 200);
});

test("admin guard rejects a signed-in user not listed in ADMIN_EMAILS", () => {
  const result = runAdminGuard(
    { user: { email: "teacher@example.com" } },
    "admin@example.com"
  );
  assert.equal(result.nextCalled, false);
  assert.equal(result.response.statusCode, 403);
});

test("admin guard rejects requests without a signed-in user", () => {
  const result = runAdminGuard({}, "admin@example.com");
  assert.equal(result.nextCalled, false);
  assert.equal(result.response.statusCode, 401);
});

test("admin guard fails closed when ADMIN_EMAILS is not configured", () => {
  const result = runAdminGuard({ user: { email: "admin@example.com" } }, undefined);
  assert.equal(result.nextCalled, false);
  assert.equal(result.response.statusCode, 503);
});
