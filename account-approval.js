const SPECIAL_OWNER_EMAIL = String(process.env.SPECIAL_OWNER_EMAIL || "").trim().toLowerCase();

// Account approval is no longer required for tutors or learners.
function getInitialApprovalStatus() {
  return "approved";
}

module.exports = { SPECIAL_OWNER_EMAIL, getInitialApprovalStatus };
