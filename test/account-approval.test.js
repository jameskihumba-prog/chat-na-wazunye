const test = require("node:test");
const assert = require("node:assert/strict");

process.env.SPECIAL_OWNER_EMAIL = "owner@example.test";

const { getInitialApprovalStatus } = require("../account-approval");
const { requireAdmin, requireOwner } = require("../admin");

test("new teacher and learner accounts are approved automatically", () => {
  assert.equal(getInitialApprovalStatus("teacher@example.com", false), "approved");
  assert.equal(getInitialApprovalStatus("learner@example.com", false, "learner"), "pending");
});

test("new teacher and learner accounts are approved when auto-approval is ON", () => {
  assert.equal(getInitialApprovalStatus("teacher@example.com", true), "approved");
  assert.equal(getInitialApprovalStatus("learner@example.com", true, "learner"), "pending");
});

test("the special owner account is approved even when auto-approval is OFF", () => {
  assert.equal(getInitialApprovalStatus("owner@example.test", false), "approved");
  assert.equal(getInitialApprovalStatus("  owner@example.test  ", false), "approved");
});

test("legacy auto-approval setting no longer restricts new accounts", () => {
  assert.equal(getInitialApprovalStatus("teacher@example.com", "true"), "approved");
  assert.equal(getInitialApprovalStatus("teacher@example.com", 1), "approved");
  assert.equal(getInitialApprovalStatus("teacher@example.com", null), "approved");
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


function runOwnerGuard(session) {
  const response = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let nextCalled = false;
  requireOwner({ session }, response, () => { nextCalled = true; });
  return { response, nextCalled };
}

test("owner guard allows the special owner email (case-insensitive)", () => {
  const result = runOwnerGuard({ user: { email: " owner@example.test " } });
  assert.equal(result.nextCalled, true);
  assert.equal(result.response.statusCode, 200);
});

test("owner guard rejects another administrator", () => {
  const result = runOwnerGuard({ user: { email: "admin@example.com" } });
  assert.equal(result.nextCalled, false);
  assert.equal(result.response.statusCode, 403);
});

test("owner guard rejects requests without a signed-in user", () => {
  const result = runOwnerGuard({});
  assert.equal(result.nextCalled, false);
  assert.equal(result.response.statusCode, 403);
});

const { createRegisteredAccount } = require("../register-account");

function registrationClient({ autoApprove = false, failAt } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, " ").trim();
      calls.push({ sql: normalized, params });
      if (failAt && normalized.includes(failAt)) {
        throw new Error("simulated database failure");
      }
      if (normalized === "SELECT setting_value FROM platform_settings WHERE setting_key='auto_approve_accounts'") {
        return { rows: [{ setting_value: autoApprove }] };
      }
      if (normalized.startsWith("INSERT INTO users")) {
        return { rows: [{
          id: 42,
          full_name: params[0],
          email: params[1],
          country: params[3],
          role: params[5],
          approval_status: params[6]
        }] };
      }
      return { rows: [] };
    }
  };
}

function sampleAccount(role = "tutor", email = role + "@example.com") {
  return {
    name: "Test Account",
    email,
    phone: null,
    country: "Kenya",
    passwordHash: "test-password-hash",
    role,
    languages: ["Swahili"],
    hourlyRate: role === "tutor" ? 500 : null,
    profileDescription: "Test profile",
    teachingExperience: "One year",
    availability: "Weekends",
    rewardUsd: 3
  };
}

test("registration creates teacher profile and a locked one-time $3 reward", async () => {
  const client = registrationClient({ autoApprove: false });
  const user = await createRegisteredAccount(client, sampleAccount("tutor"));
  assert.equal(user.approval_status, "approved");
  assert.ok(client.calls.some(call => call.sql.startsWith("INSERT INTO tutor_profiles")));
  const reward = client.calls.find(call => call.sql.startsWith("INSERT INTO wallet_transactions"));
  assert.ok(reward, "teacher reward insert should occur");
  assert.deepEqual(reward.params, [
    42, 3, "MEMBERSHIP-REWARD-42",
    "One-time $3 teacher welcome reward. Locked until first completed class."
  ]);
  assert.match(reward.sql, /'membership_reward'/);
  assert.match(reward.sql, /'locked'/);
  assert.equal(client.calls.at(-1).sql, "COMMIT");
});

test("teacher registration uses automatic approval when enabled", async () => {
  const client = registrationClient({ autoApprove: true });
  const user = await createRegisteredAccount(client, sampleAccount("tutor"));
  assert.equal(user.approval_status, "approved");
});

test("learner registration creates learner profile and no teacher reward", async () => {
  const client = registrationClient({ autoApprove: true });
  const user = await createRegisteredAccount(client, sampleAccount("learner"));
  assert.equal(user.approval_status, "pending");
  assert.ok(client.calls.some(call => call.sql.startsWith("INSERT INTO learner_profiles")));
  assert.equal(client.calls.some(call => call.sql.startsWith("INSERT INTO tutor_profiles")), false);
  assert.equal(client.calls.some(call => call.sql.startsWith("INSERT INTO wallet_transactions")), false);
  assert.equal(client.calls.at(-1).sql, "COMMIT");
});

test("learner registration remains pending when automatic approval is disabled", async () => {
  const client = registrationClient({ autoApprove: false });
  const user = await createRegisteredAccount(client, sampleAccount("learner"));
  assert.equal(user.approval_status, "pending");
});

test("special owner teacher account is approved even when automatic approval is disabled", async () => {
  const client = registrationClient({ autoApprove: false });
  const user = await createRegisteredAccount(
    client,
    sampleAccount("tutor", " owner@example.test ")
  );
  assert.equal(user.approval_status, "approved");
});

test("registration rolls back if profile or reward creation fails", async () => {
  for (const failAt of ["INSERT INTO tutor_profiles", "INSERT INTO wallet_transactions"]) {
    const client = registrationClient({ autoApprove: true, failAt });
    await assert.rejects(
      createRegisteredAccount(client, sampleAccount("tutor")),
      /simulated database failure/
    );
    assert.equal(client.calls.at(-1).sql, "ROLLBACK");
    assert.equal(client.calls.some(call => call.sql === "COMMIT"), false);
  }
});

test("registration rolls back if account creation fails", async () => {
  const client = registrationClient({ failAt: "INSERT INTO users" });
  await assert.rejects(
    createRegisteredAccount(client, sampleAccount("learner")),
    /simulated database failure/
  );
  assert.equal(client.calls.at(-1).sql, "ROLLBACK");
});
