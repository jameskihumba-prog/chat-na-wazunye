const { getInitialApprovalStatus } = require("./account-approval");

async function createRegisteredAccount(client, account) {
  await client.query("BEGIN");
  try {
    const approvalStatus = account.approvalStatus || getInitialApprovalStatus(account.email, true, account.role);

    const result = await client.query(
      `INSERT INTO users
       (full_name, email, phone, country, password_hash, role, approval_status, profile_photo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, full_name, email, country, role, approval_status, profile_photo`,
      [
        account.name,
        account.email,
        account.phone,
        account.country,
        account.passwordHash,
        account.role,
        approvalStatus,
        account.profilePhoto || null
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
          "One-time $3 teacher welcome reward. Locked until first completed class."
        ]
      );
    } else {
      await client.query(
        `INSERT INTO learner_profiles
         (user_id, languages_wanted, bio, intended_budget_usd)
         VALUES ($1, $2, $3, $4)`,
        [user.id, account.languages, account.bio || "", account.intendedBudgetUsd ?? null]
      );
    }

    // Send a role-aware welcome message to every newly registered member.
    const welcomeMessage = account.role === "tutor"
      ? "Welcome to Teach & Earn! 🎉\\n\\nWe are excited to have you join the Teach & Earn community. This is your opportunity to grow, connect with learners, share your knowledge, and turn your teaching skills into earnings.\\n\\n📌 IMPORTANT: SAVE OUR WEBSITE LINK NOW!\\nOpen and save this website link now: https://teach-and-earn.teachandearn.workers.dev/ . Add it to your phone's home screen or bookmarks for quick access.\\n\\nKeep checking your account and learner requests regularly. New learners may be looking for a teacher, and checking often helps you respond quickly so you don't miss valuable teaching opportunities. Staying active and checking for requests is a great habit that can help you earn more!\\n\\nReady to unlock more opportunities?\\n\\nBecome an active member by choosing a package and unlock more features, reach more learners, access additional teaching tools, and grow your earning potential.\\n\\nDon't just watch opportunities pass you by — take the next step today!\\n\\nJoin, upgrade, unlock more, and start earning with Teach & Earn.\\n\\nYour knowledge has value. Let the world benefit from it! 🌟"
      : "Welcome to Teach & Earn! 🎉\\n\\nWe are excited to have you join the Teach & Earn community. We hope you find the right teacher and enjoy learning with us.\\n\\nExplore the platform, complete your profile, and check back regularly for updates and learning opportunities.\\n\\nYour learning journey starts here! 🌟";

    await client.query(
      "INSERT INTO support_messages (user_id, sender_role, message) VALUES ($1, 'admin', $2)",
      [user.id, welcomeMessage]
    );

    await client.query("COMMIT");
    return user;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

module.exports = { createRegisteredAccount };
