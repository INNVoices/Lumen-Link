import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig, profileCapabilities } from "../src/config.js";

test("Business profile enables workspace writes only when selected", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-config-"));
  try {
    const configPath = path.join(directory, "config.json");
    await writeFile(configPath, JSON.stringify({
      workspaceRoot: directory,
      commandAllowlist: { npm: "npm.cmd" },
      allowGitCommit: true, allowGitNetwork: true
    }));
    const business = loadConfig(["--config", configPath, "--profile", "chatgpt-business"]);
    const pro = loadConfig(["--config", configPath, "--profile", "chatgpt-pro"]);
    assert.equal(business.profile, "chatgpt-business");
    assert.equal(business.allowGitCommit, true);
    assert.deepEqual(business.commandAllowlist, { npm: "npm.cmd" });
    assert.equal(profileCapabilities(business.profile).workspaceWrite, true);
    assert.equal(pro.allowGitCommit, false);
    assert.equal(pro.allowGitNetwork, false);
    assert.equal(business.allowGitNetwork, true);
    assert.equal(profileCapabilities(pro.profile).workspaceWrite, false);
    assert.equal(profileCapabilities(pro.profile).commands, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("l2ue5 IDA profile has no local workspace and requires an explicit upstream", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-ida-config-"));
  try {
    const configPath = path.join(directory, "config.json");
    await writeFile(configPath, JSON.stringify({
      upstreams: [{
        name: "ida_bridge_v2",
        transport: "streamable-http",
        url: "http://127.0.0.1:28755/mcp",
        tokenKey: "l2ue5-ida-token",
        readOnlyTools: []
      }]
    }));
    const config = loadConfig(["--config", configPath, "--profile", "l2ue5-ida-readonly"]);
    assert.equal(config.workspaceRoot, undefined);
    assert.equal(profileCapabilities(config.profile).workspaceRead, false);
    assert.equal(profileCapabilities(config.profile).upstreamWrite, false);
    assert.throws(() => loadConfig(["--config", path.join(directory, "missing.json"), "--profile", "l2ue5-ida-readonly"]), /requires an explicitly configured remote IDA upstream/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a workspace root is never guessed for ChatGPT profiles", () => {
  assert.throws(() => loadConfig(["--profile", "chatgpt-business", "--config", path.join(os.tmpdir(), "missing-gpt-agent-config.json")]), /workspaceRoot/);
});

test("commit signature defaults to INNVoices-GPT and rejects unsafe names", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gpt-agent-author-config-"));
  try {
    const configPath = path.join(directory, "gpt-agent.config.json");
    await writeFile(configPath, JSON.stringify({ workspaceRoot: directory }));
    assert.equal(loadConfig(["--config", configPath, "--profile", "chatgpt-business"]).commitAuthorName, "INNVoices-GPT");
    await writeFile(configPath, JSON.stringify({ workspaceRoot: directory, commitAuthorName: "Team Bot" }));
    assert.equal(loadConfig(["--config", configPath, "--profile", "chatgpt-business"]).commitAuthorName, "Team Bot");
    await writeFile(configPath, JSON.stringify({ workspaceRoot: directory, commitAuthorName: "x <evil@example.com>" }));
    assert.throws(() => loadConfig(["--config", configPath, "--profile", "chatgpt-business"]), /commitAuthorName/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
