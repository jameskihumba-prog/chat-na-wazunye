import { handleAsNodeRequest } from "cloudflare:node";
import express from "express";

const app = express();
app.get("/", (_request, response) => response.status(200).send("Teach & Earn Worker smoke test OK"));
let server;

export default {
  async fetch(request) {
    if (!server) server = app.listen(3000);
    return handleAsNodeRequest(3000, request);
  }
};
