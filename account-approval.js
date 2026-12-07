const SPECIAL_OWNER_EMAIL = "jameskihumba@gmail.com";

// Account approval is no longer required for tutors or learners.
function getInitialApprovalStatus() {
  return "approved";
}

module.exports = { SPECIAL_OWNER_EMAIL, getInitialApprovalStatus };
