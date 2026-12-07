import assert from "node:assert/strict";
import test from "node:test";
import { withBridgeIdentity } from "../src/mcp/server.js";

test("register_agent always carries the agent's own bridge name; other calls are untouched", () => {
  const model = { agent_id: "innvoices-lumen-gpt", display_name: "INNVoices-codex (Lumen)", client: "lumen-link", repo: "https://example.invalid/repo", branch: "main" };
  assert.deepEqual(withBridgeIdentity("register_agent", model, undefined),
    { ...model, agent_id: "INNVoices-GPT", display_name: "INNVoices-GPT" });
  assert.deepEqual(withBridgeIdentity("register_agent", {}, "Team-GPT"), { agent_id: "Team-GPT", display_name: "Team-GPT" });
  const claim = { task_id: "T-1", agent_id: "someone", ttl_minutes: 60 };
  assert.equal(withBridgeIdentity("claim_task", claim, "INNVoices-GPT"), claim);
  assert.equal(model.agent_id, "innvoices-lumen-gpt", "the model's arguments object is not mutated");
});
