# Teach & Earn

Teach & Earn is a language-learning marketplace with teacher memberships, wallet rewards, learner requests, practice profiles and M-Pesa STK Push checkout.

## Install and run
1. Use Node.js 18 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env`.
4. Set `DATABASE_URL` and a long random `SESSION_SECRET`.
5. Set your Daraja settings (see below).
6. Run `npm start`.

## Daraja Buy Goods / Till setup

For a Buy Goods STK Push, set:

- `DARAJA_ENV=production` only after your production app and credentials are approved.
- `DARAJA_SHORTCODE` to the Safaricom Store / Head Office number used for Go-Live.
- `DARAJA_PARTY_B` to the customer-facing Buy Goods Till number.
- `DARAJA_TRANSACTION_TYPE=CustomerBuyGoodsOnline`.
- `DARAJA_PASSKEY` to the Lipa Na M-Pesa Online passkey issued for that shortcode.
- `DARAJA_CONSUMER_KEY` and `DARAJA_CONSUMER_SECRET` to the production application's credentials.
- `CALLBACK_URL` to your public HTTPS URL ending in `/api/mpesa/callback`.

For a PayBill integration, use `CustomerPayBillOnline` and the appropriate PayBill shortcode and passkey instead. Never put Daraja secrets in browser files or commit them to GitHub.

## Memberships and rewards

The configured packages are Basic (KES 100, 3 daily matches), Plus (KES 300, 7 daily matches) and Premium (KES 600, 15 daily matches), each for 30 days. The one-time USD $3 teacher reward is created as locked and becomes available only after a verified successful package payment.

Daily match usage is tracked per teacher using the Africa/Nairobi calendar date. Genuine learner information is not returned by the public marketplace preview endpoint; practice profiles remain separate.

## Withdrawal administration

Withdrawal review is protected by the server-side `ADMIN_USER_IDS` allow-list. Set it in the hosting environment to a comma-separated list of trusted account IDs. An account ID can be read from `GET /api/me` after signing in.

Admin endpoints:

- `GET /api/admin/withdrawals` (optional `?status=pending`)
- `PATCH /api/admin/withdrawals/:id` with `{"status":"approved"}`, `{"status":"rejected","adminNote":"..."}`, or `{"status":"paid","adminNote":"Transfer reference ..."}`.

Approving a request does not transfer money. Rejecting a request automatically restores the reserved amount to the teacher's available wallet balance. Mark a request paid only after the actual payout has been sent through your chosen provider.

## Deployment notes

Set environment variables in the hosting provider's private environment settings. Do not store production credentials in this repository. Review code changes on a separate branch before merging or deploying to the live service.
