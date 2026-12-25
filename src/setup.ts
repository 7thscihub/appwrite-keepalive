#!/usr/bin/env bun
/**
 * Setup script for appwrite-keepalive
 *
 * Checks that the configured Appwrite API key can access the project.
 * Run this once before enabling the GitHub Action.
 *
 * Usage: bun run setup
 */

import { Client, Databases } from "node-appwrite";

async function setup(): Promise<void> {
  console.log("appwrite-keepalive setup");
  console.log("─".repeat(40));

  const endpoint = process.env.APPWRITE_ENDPOINT;
  const projectId = process.env.APPWRITE_PROJECT_ID;
  const apiKey = process.env.APPWRITE_API_KEY;

  if (!endpoint || !projectId || !apiKey) {
    console.error("Missing required environment variables:");
    if (!endpoint) console.error("  - APPWRITE_ENDPOINT");
    if (!projectId) console.error("  - APPWRITE_PROJECT_ID");
    if (!apiKey) console.error("  - APPWRITE_API_KEY");
    process.exit(1);
  }

  console.log(`Endpoint: ${endpoint}`);
  console.log(`Project: ${projectId}`);
  console.log("");

  const client = new Client();
  client.setEndpoint(endpoint).setProject(projectId).setKey(apiKey);

  const databases = new Databases(client);
  console.log("Checking Appwrite API access...");
  const { total } = await databases.list();
  console.log(`  Connected. Found ${total} database(s).`);

  console.log("");
  console.log("─".repeat(40));
  console.log("Setup check complete.");
  console.log("");
  console.log("Next steps:");
  console.log("1. Add these secrets to your GitHub repo:");
  console.log("   - APPWRITE_ENDPOINT");
  console.log("   - APPWRITE_PROJECT_ID");
  console.log("   - APPWRITE_API_KEY");
  console.log("");
  console.log("2. Enable the GitHub Action workflow");
  console.log("");
  console.log("The keepalive workflow is ready to send a read-only API heartbeat.");
}

setup().catch((error) => {
  console.error("Setup failed:", error);
  process.exit(1);
});
