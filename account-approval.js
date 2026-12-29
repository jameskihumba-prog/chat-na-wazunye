const SPECIAL_OWNER_EMAIL = String(process.env.SPECIAL_OWNER_EMAIL || "").trim().toLowerCase();

// Learner registrations wait for administrator review. Teacher package
// activation remains a separate process.
function getInitialApprovalStatus(email, isRegistration, role) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  if (SPECIAL_OWNER_EMAIL && normalizedEmail === SPECIAL_OWNER_EMAIL) return "approved";
  return String(role || "").trim().toLowerCase() === "learner" ? "pending" : "approved";
}

module.exports = { SPECIAL_OWNER_EMAIL, getInitialApprovalStatus };
