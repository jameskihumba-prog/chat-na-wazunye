const SPECIAL_OWNER_EMAIL = "jameskihumba@gmail.com";

function getInitialApprovalStatus(email, autoApprove) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  return normalizedEmail === SPECIAL_OWNER_EMAIL || autoApprove === true
    ? "approved"
    : "pending";
}

module.exports = { SPECIAL_OWNER_EMAIL, getInitialApprovalStatus };
