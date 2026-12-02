require("dotenv").config();
const express = require("express");
const path = require("path");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const required = ["DARAJA_CONSUMER_KEY","DARAJA_CONSUMER_SECRET","DARAJA_SHORTCODE","DARAJA_PASSKEY","CALLBACK_URL"];
function configCheck() {
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) throw new Error("Server payment setup is incomplete. Missing: " + missing.join(", "));
}
function normalizePhone(value) {
  let p = String(value || "").replace(/\s+/g, "");
  if (p.startsWith("+")) p = p.slice(1);
  if (p.startsWith("0")) p = "254" + p.slice(1);
  if (!/^254[17]\d{8}$/.test(p)) throw new Error("Enter a valid Kenyan M-Pesa number, e.g. 0712345678.");
  return p;
}
async function getToken() {
  const auth = Buffer.from(`${process.env.DARAJA_CONSUMER_KEY}:${process.env.DARAJA_CONSUMER_SECRET}`).toString("base64");
  const response = await fetch("https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials", {
    headers: { Authorization: `Basic ${auth}` }
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error("Unable to authenticate with Safaricom Daraja.");
  return data.access_token;
}
app.post("/api/stkpush", async (req, res) => {
  try {
    configCheck();
    const phone = normalizePhone(req.body.phone);
    const amount = Math.floor(Number(req.body.amount));
    if (!Number.isFinite(amount) || amount < 1 || amount > 150000) return res.status(400).json({error:"Enter an amount between KES 1 and KES 150,000."});
    const token = await getToken();
    const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, "").slice(0,14);
    const shortcode = process.env.DARAJA_SHORTCODE;
    const password = Buffer.from(shortcode + process.env.DARAJA_PASSKEY + timestamp).toString("base64");
    const transactionType = process.env.DARAJA_TRANSACTION_TYPE || "CustomerPayBillOnline";
    const payload = {
      BusinessShortCode: shortcode, Password: password, Timestamp: timestamp,
      TransactionType: transactionType, Amount: amount, PartyA: phone,
      PartyB: process.env.DARAJA_PARTY_B || shortcode, PhoneNumber: phone,
      CallBackURL: process.env.CALLBACK_URL,
      AccountReference: (process.env.ACCOUNT_REFERENCE || "Chat na Wazunye").slice(0,12),
      TransactionDesc: "Payment to Chat na Wazunye"
    };
    const response = await fetch("https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest", {
      method:"POST", headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
      body:JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok || data.ResponseCode !== "0") return res.status(400).json({error:data.errorMessage || data.ResponseDescription || "Safaricom did not accept the payment request."});
    res.json({message:"M-Pesa prompt sent. Check your phone and enter your M-Pesa PIN to complete payment.", checkoutRequestId:data.CheckoutRequestID});
  } catch (err) {
    console.error(err.message);
    res.status(500).json({error:err.message || "Payment request failed."});
  }
});
// Safaricom posts the final transaction result here. Store/verify callback data in a database before using it for fulfilment.
app.post("/api/mpesa/callback", (req, res) => {
  console.log("M-Pesa callback received:", JSON.stringify(req.body));
  res.json({ResultCode:0,ResultDesc:"Accepted"});
});
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Chat na Wazunye payment site running on port ${port}`));
