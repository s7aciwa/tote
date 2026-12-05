// Tests for skills/validate.mjs, run with node:test (pnpm test:skills). The real skill must
// pass; each broken copy must fail with the matching problem.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { URL, fileURLToPath } from "node:url";
import {
  ALLOWED_KEYS,
  HOST_COPIES,
  parseHostSkill,
  parseSkill,
  validateHostCopy,
  validateOpenAiYaml,
  validateSkillDir,
  validateSkillText,
} from "./validate.mjs";

const dir = fileURLToPath(new URL("./tote", import.meta.url));
const SKILL = readFileSync(new URL("./tote/SKILL.md", import.meta.url), "utf8");
const OPENAI = readFileSync(new URL("./tote/agents/openai.yaml", import.meta.url), "utf8");

/** SKILL.md with one frontmatter line replaced (or removed when to is null). */
function edit(from, to) {
  assert.ok(SKILL.includes(from), `fixture line missing: ${from}`);
  return SKILL.replace(from, to === null ? "" : to);
}

function problemsOf(text, dirName = "tote") {
  return validateSkillText(text, dirName);
}

function assertProblem(text, pattern, dirName) {
  const problems = problemsOf(text, dirName);
  assert.ok(
    problems.some((problem) => pattern.test(problem)),
    `expected ${String(pattern)} in ${JSON.stringify(problems)}`,
  );
}

describe("skills/tote", () => {
  it("is valid", () => {
    assert.deepEqual(validateSkillDir(dir), []);
  });

  it("uses only the six Agent Skills fields, with a short one-line description", () => {
    const { fields, problems } = parseSkill(SKILL);
    assert.deepEqual(problems, []);
    for (const key of Object.keys(fields)) assert.ok(ALLOWED_KEYS.includes(key), key);
    assert.equal(fields.name, "tote");
    assert.ok(fields.description.length < 160);
    assert.ok(!fields.description.includes("\n"));
  });
});

describe("validator rules", () => {
  it("requires frontmatter on line 1", () => {
    assertProblem(`\n${SKILL}`, /line 1/);
    assertProblem(SKILL.replace(/^---\n/, ""), /line 1/);
  });

  it("refuses keys outside the six fields, host-only keys included", () => {
    for (const key of ["when_to_use: x", "paths: src", "argument-hint: x", "version: 1"]) {
      assertProblem(edit("license: UNLICENSED", `license: UNLICENSED\n${key}`), /is not allowed/);
    }
  });

  it("checks the name pattern and the folder", () => {
    for (const bad of ["Tote", "-tote", "tote-", "to--te", "to_te", "a".repeat(65), ""]) {
      assertProblem(edit("name: tote", `name: ${bad}`), /name/);
    }
    assertProblem(SKILL, /does not match the folder/, "tote-skill");
    assert.deepEqual(problemsOf(edit("name: tote", "name: tote-shop"), "tote-shop"), []);
  });

  it("checks the description: present, one line, under 160 characters", () => {
    const line = SKILL.split("\n").find((l) => l.startsWith("description: "));
    assertProblem(edit(line, `description: ${"x".repeat(160)}`), /limit 159/);
    assert.deepEqual(problemsOf(edit(line, `description: ${"x".repeat(159)}`)), []);
    assertProblem(edit(line, "description: |\n  two\n  lines"), /description|YAML subset/);
    assertProblem(edit(line, null), /description is required/);
    assertProblem(edit(line, "description: Tote: shop"), /one-line string/);
  });

  it("checks compatibility length and metadata shape", () => {
    const line = SKILL.split("\n").find((l) => l.startsWith("compatibility: "));
    assertProblem(edit(line, `compatibility: ${"x".repeat(501)}`), /compatibility/);
    assertProblem(edit('metadata:\n  version: "0.1.0"', "metadata: flat"), /metadata/);
    assertProblem(edit('  version: "0.1.0"', '  version: "0.1.0"\n  version: "2"'), /repeated/);
  });

  it("limits the body to under 200 lines", () => {
    assertProblem(`${SKILL}${"\nfiller".repeat(200)}`, /body is \d+ lines/);
  });

  it("requires the safety instructions", () => {
    assertProblem(SKILL.replaceAll("Never pay", "Pay"), /Never pay/);
    assertProblem(SKILL.replaceAll("never upgrade", "upgrade"), /never upgrade/);
    assertProblem(SKILL.replaceAll("Never pass `--show-handoff`", "Pass it"), /show-handoff/);
  });
});

describe("host skill copies", () => {
  const shared = SKILL;
  const copies = Object.fromEntries(
    HOST_COPIES.map((copy) => [copy.host, readFileSync(copy.url, "utf8")]),
  );

  it("match the shared body and keep only the documented host frontmatter", () => {
    assert.deepEqual(validateHostCopy(copies.hermes, shared, "hermes"), []);
    assert.deepEqual(validateHostCopy(copies.openclaw, shared, "openclaw"), []);
    const hermes = parseHostSkill(copies.hermes, "hermes");
    assert.deepEqual(hermes.fields.metadata.hermes.requires_toolsets, ["terminal"]);
    const openclaw = parseHostSkill(copies.openclaw, "openclaw");
    assert.deepEqual(openclaw.fields.metadata.openclaw.requires, {
      bins: ["node"],
      env: ["TOTE_HOME"],
    });
    assert.equal(openclaw.fields["command-dispatch"], undefined);
  });

  it("fails when a copy body differs from the shared body", () => {
    for (const host of ["hermes", "openclaw"]) {
      const changed = copies[host].replace("size EU 43", "size EU 99");
      const problems = validateHostCopy(changed, shared, host);
      assert.ok(
        problems.some((problem) => problem === "body differs from skills/tote/SKILL.md"),
        JSON.stringify(problems),
      );
    }
  });

  it("refuses a frontmatter key outside the documented host keys", () => {
    const hermesTop = copies.hermes.replace(
      "license: UNLICENSED\n",
      "license: UNLICENSED\nwhen_to_use: x\n",
    );
    assert.ok(
      validateHostCopy(hermesTop, shared, "hermes").some((problem) => /not allowed/.test(problem)),
    );
    const hermesNested = copies.hermes.replace(
      "requires_toolsets: [terminal]\n",
      "requires_toolsets: [terminal]\n    made_up: [nope]\n",
    );
    assert.ok(
      validateHostCopy(hermesNested, shared, "hermes").some((problem) =>
        /not a documented host key/.test(problem),
      ),
    );
    const openclawTop = copies.openclaw.replace(
      "license: UNLICENSED\n",
      "license: UNLICENSED\npaths: src\n",
    );
    assert.ok(
      validateHostCopy(openclawTop, shared, "openclaw").some((problem) =>
        /not allowed/.test(problem),
      ),
    );
  });

  it("requires command-tool when command-dispatch is tool", () => {
    const dispatched = copies.openclaw.replace(
      "license: UNLICENSED\n",
      "license: UNLICENSED\ncommand-dispatch: tool\n",
    );
    assert.ok(
      validateHostCopy(dispatched, shared, "openclaw").some((problem) =>
        /command-tool is required/.test(problem),
      ),
    );
  });
});

describe("agents/openai.yaml", () => {
  it("is valid", () => {
    assert.deepEqual(validateOpenAiYaml(OPENAI), []);
  });

  it("refuses a non-loopback URL and credentials", () => {
    const remote = OPENAI.replace("http://127.0.0.1:8765/mcp", "https://tote.example/mcp");
    assert.ok(validateOpenAiYaml(remote).some((p) => p.includes("url")));
    const token = `${OPENAI}      bearer_token: "abc"\n`;
    assert.ok(validateOpenAiYaml(token).some((p) => p.includes("credential")));
  });
});
