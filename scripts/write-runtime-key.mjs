import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { SecretStore } from "../dist/secrets/keyring.js";

const target = process.argv[2];
if (!target) {
  process.stderr.write("A temporary secret-file path is required.\n");
  process.exit(2);
}

const localAppData = process.env.LOCALAPPDATA || homedir();
const secretRoot = resolve(localAppData, "INNVoices", "GPT-Agent", "secrets");
const resolvedTarget = resolve(target);
if (dirname(resolvedTarget).toLowerCase() !== secretRoot.toLowerCase() ||
    !/^runtime-key-[a-f0-9-]+\.tmp$/i.test(resolvedTarget.split(/[\\/]/).pop() || "")) {
  process.stderr.write("The temporary secret path is outside the protected GPT-Agent secret directory.\n");
  process.exit(2);
}

const secret = new SecretStore().get("tunnel-runtime");
if (!secret) {
  process.stderr.write("No tunnel runtime key is stored in the operating-system credential store.\n");
  process.exit(3);
}

writeFileSync(resolvedTarget, secret, { encoding: "utf8", flag: "wx", mode: 0o600 });
