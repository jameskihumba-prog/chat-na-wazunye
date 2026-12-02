# Chat na Wazunye M-Pesa payment website

This project includes a responsive payment page and a Node.js backend that requests Safaricom Daraja STK Push payments.

## Important before accepting real payments
The phone number `0729595813` is displayed as the business WhatsApp/contact number and prefilled as the customer's phone number. **A phone number alone is not enough to initiate an STK Push to a merchant.** You need a Safaricom Daraja app plus the correct PayBill/Till shortcode and passkey. Do not put Daraja secrets in the browser.

## Setup
1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env`.
4. Fill in Daraja credentials and merchant shortcode/passkey. Keep `.env` private.
5. Set `CALLBACK_URL` to the public HTTPS URL ending in `/api/mpesa/callback`.
6. Run `npm start`, then open `http://localhost:3000`.

Use Daraja sandbox credentials and a sandbox shortcode first. Switch to production credentials only after Safaricom has approved your production setup.

## Before going live
- Configure the correct transaction type: PayBill or Buy Goods/Till.
- Persist callback results in a database and verify transaction status before marking an order paid.
- Add order IDs, duplicate-request protection, rate limiting, HTTPS, monitoring, and appropriate privacy/retention controls.
- Never treat a successful STK Push initiation response as proof that the customer paid.
