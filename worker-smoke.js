import { handleAsNodeRequest } from "cloudflare:node";
import express from "express";
import fs from "node:fs";
import path from "node:path";
void fs;
void path;

const app = express();
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.get("/", (_request, response) => response.status(200).send("Express body parser smoke test OK"));

let server;
export default {
  async fetch(request) {
    if (!server) server = app.listen(3000);
    return handleAsNodeRequest(3000, request);
  }
};
