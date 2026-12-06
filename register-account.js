const { getInitialApprovalStatus } = require("./account-approval");

async function createRegisteredAccount(client, account) {
  await client.query("BEGIN");
  try {
    const autoApproveResult = await client.query(
      "SELECT setting_value FROM platform_settings WHERE setting_key='auto_approve_accounts'"
    );
    const autoApprove = autoApproveResult.rows[0]?.setting_value === true;
    const approvalStatus = getInitialApprovalStatus(account.email, autoApprove);

    const result = await client.query(
      `INSERT INTO users
       (full_name, email, phone, country, password_hash, role, approval_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, full_name, email, country, role, approval_status`,
      [
        account.name,
        account.email,
        account.phone,
        account.country,
        account.passwordHash,
        account.role,
        approvalStatus
      ]
    );
    const user = result.rows[0];

    if (account.role === "tutor") {
      await client.query(
        `INSERT INTO tutor_profiles
         (user_id, languages, hourly_rate, profile_description,
          teaching_experience, availability)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          user.id,
          account.languages,
          account.hourlyRate,
          account.profileDescription,
          account.teachingExperience,
          account.availability
        ]
      );

      await client.query(
        `INSERT INTO wallet_transactions
         (tutor_id, transaction_type, amount, currency,
          status, reference, description)
         VALUES ($1, 'membership_reward', $2, 'USD',
                 'locked', $3, $4)
         ON CONFLICT (reference) DO NOTHING`,
        [
          user.id,
          account.rewardUsd,
          "MEMBERSHIP-REWARD-" + user.id,
          "One-time new teacher membership reward. Locked until first successful package payment."
        ]
      );
    } else {
      await client.query(
        `INSERT INTO learner_profiles
         (user_id, languages_wanted)
         VALUES ($1, $2)`,
        [user.id, account.languages]
      );
    }

    await client.query("COMMIT");
    return user;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

module.exports = { createRegisteredAccount };
