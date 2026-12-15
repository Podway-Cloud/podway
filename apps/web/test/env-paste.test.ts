import { describe, it, expect } from "vitest";
import { parseEnvBlob, looksLikeEnvBlob, parsePastedEnv } from "@/lib/env-paste";

describe("parseEnvBlob", () => {
  it("parses KEY=VALUE lines, skipping blanks, comments, and junk", () => {
    const text = [
      "# a comment",
      "",
      "OPENAI_API_KEY=sk-123",
      "export ADMIN_PASSWORD=hunter2",
      "not a key line",
      "lowercase=nope",
    ].join("\n");
    expect(parseEnvBlob(text)).toEqual([
      { key: "OPENAI_API_KEY", value: "sk-123" },
      { key: "ADMIN_PASSWORD", value: "hunter2" },
    ]);
  });

  it("strips surrounding quotes and unquoted inline comments", () => {
    expect(parseEnvBlob(`A="one two"`)).toEqual([{ key: "A", value: "one two" }]);
    expect(parseEnvBlob(`B='x y'`)).toEqual([{ key: "B", value: "x y" }]);
    expect(parseEnvBlob(`C=bar # trailing`)).toEqual([{ key: "C", value: "bar" }]);
    // A '#' inside quotes is NOT a comment.
    expect(parseEnvBlob(`D="a # b"`)).toEqual([{ key: "D", value: "a # b" }]);
  });

  it("keeps the last value when a key repeats", () => {
    expect(parseEnvBlob("K=1\nK=2")).toEqual([{ key: "K", value: "2" }]);
  });

  it("tolerates CRLF line endings", () => {
    expect(parseEnvBlob("A=1\r\nB=2")).toEqual([
      { key: "A", value: "1" },
      { key: "B", value: "2" },
    ]);
  });
});

describe("looksLikeEnvBlob", () => {
  it("is true for a multi-line blob with an assignment", () => {
    expect(looksLikeEnvBlob("A=1\nB=2")).toBe(true);
    expect(looksLikeEnvBlob("# note\nA=1")).toBe(true);
  });

  it("is false for a single value (no newline) — a lone secret pastes normally", () => {
    expect(looksLikeEnvBlob("plain-single-secret-value")).toBe(false);
    expect(looksLikeEnvBlob("A=1")).toBe(false); // single line, treated as a value
  });

  it("is false for multi-line text with no assignment", () => {
    expect(looksLikeEnvBlob("just some\nprose here")).toBe(false);
  });
});

// JSON exports from the old host (move-my-project): Heroku/Netlify/Railway `--json` give an object,
// the Vercel API gives an array of {key,value}. Same review rows as a .env paste.
describe("parsePastedEnv (JSON exports)", () => {
  it("reads a {KEY: value} object, stringifying numbers/booleans and skipping objects/null", () => {
    const text = JSON.stringify({ DATABASE_URL: "postgres://x", PORT: 3000, DEBUG: false, NESTED: { a: 1 }, NIL: null, lower: "no" });
    expect(parsePastedEnv(text)).toEqual([
      { key: "DATABASE_URL", value: "postgres://x" },
      { key: "PORT", value: "3000" },
      { key: "DEBUG", value: "false" },
    ]);
  });

  it("reads an array of {key,value} or {name,value} (Vercel API)", () => {
    const text = JSON.stringify([
      { key: "A_KEY", value: "1", target: ["production"] },
      { name: "B_KEY", value: "two" },
      { key: "bad key", value: "x" },
      "junk",
    ]);
    expect(parsePastedEnv(text)).toEqual([
      { key: "A_KEY", value: "1" },
      { key: "B_KEY", value: "two" },
    ]);
  });

  it("falls back to .env parsing for non-JSON text, and to nothing for broken JSON", () => {
    expect(parsePastedEnv("A=1\nB=2")).toEqual([
      { key: "A", value: "1" },
      { key: "B", value: "2" },
    ]);
    expect(parsePastedEnv('{"A": ')).toEqual([]);
  });

  it("a single-line JSON export is a blob; a lowercase-keyed JSON value (service account) is not", () => {
    expect(looksLikeEnvBlob('{"OPENAI_API_KEY":"sk-1","PORT":3000}')).toBe(true);
    expect(looksLikeEnvBlob('{"type":"service_account","private_key":"-----BEGIN"}')).toBe(false);
  });
});
