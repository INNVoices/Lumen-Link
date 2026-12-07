import { Entry } from "@napi-rs/keyring";

const SERVICE_NAME = "INNVoices.GPT-Agent";

export class SecretStore {
  private entry(name: string): Entry {
    if (!/^[a-z][a-z0-9_-]{1,63}$/i.test(name)) throw new Error("Invalid secret name");
    const options = process.platform === "linux" ? { linux: { store: "secret-service" as const } } : undefined;
    return new Entry(SERVICE_NAME, name, options as never);
  }

  get(name: string): string | undefined { return this.entry(name).getPassword() ?? undefined; }

  set(name: string, value: string): void {
    if (!value.trim()) throw new Error("Secret value cannot be empty");
    this.entry(name).setPassword(value);
  }

  delete(name: string): void {
    try { this.entry(name).deletePassword(); } catch { /* Idempotent delete. */ }
  }
}
