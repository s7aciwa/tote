// Validates a shared skill against the rules in docs/research/R-09-hosts.md, Implications 1,
// 5 and 8, and the T-08 card: frontmatter on line 1 with only the six Agent Skills fields,
// name pattern, a one-line description under 160 characters, a body under 200 lines, the
// safety instructions present, and the Codex sidecar pointing at a loopback MCP URL.
// Host copies under integrations/ keep that body and may add only the documented host
// frontmatter (metadata.hermes, or metadata.openclaw and the OpenClaw command keys).
// No dependency: the frontmatter must use a small YAML subset, and anything else is refused.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";

/** The six Agent Skills fields (https://agentskills.io/specification). */
export const ALLOWED_KEYS = [
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
];

/** 1 to 64 characters, lowercase letters and digits, single hyphens inside. */
const NAME = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DESCRIPTION_MAX = 159;
const COMPATIBILITY_MAX = 500;
const BODY_MAX_LINES = 199;

/** Phrases the body must contain: the T-08 safety and honesty instructions. */
export const REQUIRED_PHRASES = [
  "Never pay",
  "card numbers",
  "verbatim",
  "untrusted",
  "never upgrade",
  "satisfies_pending_shipping",
  "incomplete",
  "violates",
  "--ships-to",
  "size EU 43",
  "start_request",
  "Never pass `--show-handoff`",
];

/** A YAML scalar of the subset: plain text, or one pair of double or single quotes. */
function scalar(raw) {
  const value = raw.trim();
  const quoted = /^"([^"\\]*)"$/.exec(value) ?? /^'([^']*)'$/.exec(value);
  if (quoted) return { ok: true, value: quoted[1] };
  // A plain YAML scalar cannot hold ": " or " #", nor start with an indicator character.
  if (value === "" || /^["'|>&*!%@`{[#]/.test(value) || / #|: /.test(value)) {
    return { ok: false };
  }
  return { ok: true, value };
}

/**
 * Splits SKILL.md text into frontmatter fields and body. Returns { problems, fields, body }.
 * Top-level lines are `key: value`; `metadata:` takes two-space indented `key: value` lines.
 */
export function parseSkill(text) {
  const problems = [];
  const lines = text.split("\n");
  if (lines[0] !== "---") {
    return { problems: ["frontmatter must start on line 1 with ---"], fields: {}, body: "" };
  }
  const end = lines.indexOf("---", 1);
  if (end === -1) return { problems: ["frontmatter has no closing ---"], fields: {}, body: "" };
  const fields = {};
  let inMetadata = false;
  for (const [index, line] of lines.slice(1, end).entries()) {
    const at = `frontmatter line ${String(index + 2)}`;
    const nested = /^ {2}([A-Za-z0-9_.-]+):(.*)$/.exec(line);
    if (nested && inMetadata) {
      const value = scalar(nested[2]);
      if (!value.ok) problems.push(`${at}: metadata.${nested[1]} is not a plain string`);
      else if (Object.hasOwn(fields.metadata, nested[1])) {
        problems.push(`${at}: metadata.${nested[1]} is repeated`);
      } else fields.metadata[nested[1]] = value.value;
      continue;
    }
    const top = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (!top) {
      problems.push(`${at}: not a "key: value" line of the supported YAML subset`);
      continue;
    }
    const [, key, rest] = top;
    inMetadata = false;
    if (Object.hasOwn(fields, key)) {
      problems.push(`${at}: ${key} is repeated`);
      continue;
    }
    if (key === "metadata" && rest.trim() === "") {
      fields.metadata = {};
      inMetadata = true;
      continue;
    }
    const value = scalar(rest);
    if (!value.ok) problems.push(`${at}: ${key} is not a one-line string`);
    else fields[key] = value.value;
  }
  return { problems, fields, body: lines.slice(end + 1).join("\n") };
}

/** Problems with one SKILL.md text in a folder named dirName. Empty when it is valid. */
export function validateSkillText(text, dirName) {
  const { problems, fields, body } = parseSkill(text);
  for (const key of Object.keys(fields)) {
    if (!ALLOWED_KEYS.includes(key)) problems.push(`frontmatter key ${key} is not allowed`);
  }
  const { name, description, compatibility } = fields;
  if (typeof name !== "string" || !NAME.test(name)) {
    problems.push("name must be 1 to 64 lowercase letters, digits and single inner hyphens");
  } else if (name !== dirName) {
    problems.push(`name ${name} does not match the folder ${dirName}`);
  }
  if (typeof description !== "string" || description.length === 0) {
    problems.push("description is required");
  } else if (description.length > DESCRIPTION_MAX) {
    problems.push(`description is ${String(description.length)} characters, limit 159`);
  }
  if (typeof compatibility === "string" && compatibility.length > COMPATIBILITY_MAX) {
    problems.push("compatibility is longer than 500 characters");
  }
  if (fields.metadata !== undefined && typeof fields.metadata !== "object") {
    problems.push("metadata must be a map of strings");
  }
  const bodyLines = body.replace(/\n$/, "").split("\n").length;
  if (bodyLines > BODY_MAX_LINES) {
    problems.push(`body is ${String(bodyLines)} lines, limit 199`);
  }
  for (const phrase of REQUIRED_PHRASES) {
    if (!body.includes(phrase)) problems.push(`body does not contain "${phrase}"`);
  }
  return problems;
}

/** Problems with the Codex sidecar text. It must name one MCP tool at a loopback URL. */
export function validateOpenAiYaml(text) {
  const problems = [];
  const required = [
    /^dependencies:$/m,
    /^ {2}tools:$/m,
    /^ {4}- type: "mcp"$/m,
    /^ {6}value: "tote"$/m,
    /^ {6}description: "[^"]+"$/m,
    /^ {6}transport: "streamable_http"$/m,
    /^ {6}url: "http:\/\/(?:127\.0\.0\.1|\[::1\]):\d{1,5}\/mcp"$/m,
  ];
  for (const pattern of required) {
    if (!pattern.test(text)) problems.push(`agents/openai.yaml has no line matching ${pattern}`);
  }
  if (/token|secret|bearer|authorization/i.test(text.replace(/^#.*$/gm, ""))) {
    problems.push("agents/openai.yaml must not carry a credential");
  }
  return problems;
}

/** Problems with the skill folder at dir. */
export function validateSkillDir(dir) {
  const problems = validateSkillText(readFileSync(join(dir, "SKILL.md"), "utf8"), basename(dir));
  problems.push(...validateOpenAiYaml(readFileSync(join(dir, "agents", "openai.yaml"), "utf8")));
  return problems;
}

/** Hermes `metadata.hermes` keys whose value is a flow list of strings. */
const HERMES_LIST_KEYS = [
  "tags",
  "related_skills",
  "requires_toolsets",
  "requires_tools",
  "fallback_for_toolsets",
  "fallback_for_tools",
];

/** OpenClaw optional top-level keys from the creating-skills frontmatter table. */
const OPENCLAW_TOP_KEYS = [
  "user-invocable",
  "disable-model-invocation",
  "command-dispatch",
  "command-tool",
  "command-arg-mode",
  "homepage",
];

/** `metadata.openclaw` keys whose value is one string. */
const OPENCLAW_STRING_KEYS = ["primaryEnv", "homepage", "emoji", "always"];

/** `metadata.openclaw` keys whose value is a flow list of strings. */
const OPENCLAW_LIST_KEYS = ["os"];

/** `metadata.openclaw.requires` keys whose value is a flow list of strings. */
const OPENCLAW_REQUIRES_KEYS = ["bins", "anyBins", "env", "config"];

/**
 * Host copies that must match skills/tote/SKILL.md except for the host frontmatter.
 * `url` is resolved from this file.
 */
export const HOST_COPIES = [
  { host: "hermes", url: new URL("../integrations/hermes/tote/SKILL.md", import.meta.url) },
  { host: "openclaw", url: new URL("../integrations/openclaw/tote/SKILL.md", import.meta.url) },
];

/** A flow list of plain strings, such as `[terminal]` or `["node", "TOTE_HOME"]`. */
function flowList(raw) {
  const value = raw.trim();
  if (!value.startsWith("[") || !value.endsWith("]")) return { ok: false };
  const inner = value.slice(1, -1).trim();
  if (inner === "") return { ok: true, value: [] };
  const items = [];
  for (const part of inner.split(",")) {
    const item = scalar(part);
    if (!item.ok) return { ok: false };
    items.push(item.value);
  }
  return { ok: true, value: items };
}

/**
 * Parses a host skill copy. Same subset as parseSkill, plus one documented host map
 * under metadata and, for OpenClaw, the optional command keys at the top level.
 * Returns { problems, fields, body }.
 */
export function parseHostSkill(text, host) {
  if (host !== "hermes" && host !== "openclaw") {
    return { problems: [`unknown host ${host}`], fields: {}, body: "" };
  }
  const lines = text.split("\n");
  if (lines[0] !== "---") {
    return { problems: ["frontmatter must start on line 1 with ---"], fields: {}, body: "" };
  }
  const end = lines.indexOf("---", 1);
  if (end === -1) return { problems: ["frontmatter has no closing ---"], fields: {}, body: "" };

  const problems = [];
  const fields = {};
  let meta = null;
  let hostMap = null;
  let requires = null;
  /** @type {"top" | "meta" | "host" | "requires"} */
  let section = "top";

  for (const [index, line] of lines.slice(1, end).entries()) {
    const at = `frontmatter line ${String(index + 2)}`;
    const spaces = line.match(/^( *)/)[1].length;
    if (spaces !== line.length - line.trimStart().length || ![0, 2, 4, 6].includes(spaces)) {
      problems.push(`${at}: not a "key: value" line of the supported YAML subset`);
      continue;
    }
    const matched = /^([A-Za-z0-9_-]+):(.*)$/.exec(line.slice(spaces));
    if (!matched) {
      problems.push(`${at}: not a "key: value" line of the supported YAML subset`);
      continue;
    }
    const [, key, raw] = matched;

    if (spaces === 0) {
      section = "top";
      if (Object.hasOwn(fields, key)) {
        problems.push(`${at}: ${key} is repeated`);
        continue;
      }
      if (key === "metadata" && raw.trim() === "") {
        meta = {};
        fields.metadata = meta;
        section = "meta";
        continue;
      }
      if (host === "openclaw" && OPENCLAW_TOP_KEYS.includes(key)) {
        const value = scalar(raw);
        if (!value.ok) problems.push(`${at}: ${key} is not a one-line string`);
        else fields[key] = value.value;
        continue;
      }
      if (!ALLOWED_KEYS.includes(key)) {
        problems.push(`frontmatter key ${key} is not allowed`);
        continue;
      }
      const value = scalar(raw);
      if (!value.ok) problems.push(`${at}: ${key} is not a one-line string`);
      else fields[key] = value.value;
      continue;
    }

    if (spaces === 2) {
      if (!meta) {
        problems.push(`${at}: indented key outside metadata`);
        continue;
      }
      if (raw.trim() === "") {
        const hostKey = host === "hermes" ? "hermes" : "openclaw";
        if (key !== hostKey) {
          problems.push(`${at}: metadata.${key} is not a documented host key`);
          continue;
        }
        if (hostMap) {
          problems.push(`${at}: metadata.${key} is repeated`);
          continue;
        }
        hostMap = {};
        meta[key] = hostMap;
        section = "host";
        continue;
      }
      section = "meta";
      const value = scalar(raw);
      if (!value.ok) problems.push(`${at}: metadata.${key} is not a plain string`);
      else if (Object.hasOwn(meta, key)) problems.push(`${at}: metadata.${key} is repeated`);
      else meta[key] = value.value;
      continue;
    }

    if (spaces === 4) {
      if (!hostMap) {
        problems.push(`${at}: indented key outside metadata.${host}`);
        continue;
      }
      if (host === "hermes") {
        if (!HERMES_LIST_KEYS.includes(key)) {
          problems.push(`${at}: metadata.hermes.${key} is not a documented host key`);
          continue;
        }
        const list = flowList(raw);
        if (!list.ok) problems.push(`${at}: metadata.hermes.${key} must be a flow list of strings`);
        else if (Object.hasOwn(hostMap, key))
          problems.push(`${at}: metadata.hermes.${key} is repeated`);
        else hostMap[key] = list.value;
        continue;
      }
      if (key === "requires") {
        if (raw.trim() !== "") {
          problems.push(`${at}: metadata.openclaw.requires must be a map`);
          continue;
        }
        if (requires) {
          problems.push(`${at}: metadata.openclaw.requires is repeated`);
          continue;
        }
        requires = {};
        hostMap.requires = requires;
        section = "requires";
        continue;
      }
      if (OPENCLAW_STRING_KEYS.includes(key)) {
        section = "host";
        const value = scalar(raw);
        if (!value.ok) problems.push(`${at}: metadata.openclaw.${key} is not a plain string`);
        else if (Object.hasOwn(hostMap, key)) {
          problems.push(`${at}: metadata.openclaw.${key} is repeated`);
        } else hostMap[key] = value.value;
        continue;
      }
      if (OPENCLAW_LIST_KEYS.includes(key)) {
        section = "host";
        const list = flowList(raw);
        if (!list.ok)
          problems.push(`${at}: metadata.openclaw.${key} must be a flow list of strings`);
        else if (Object.hasOwn(hostMap, key)) {
          problems.push(`${at}: metadata.openclaw.${key} is repeated`);
        } else hostMap[key] = list.value;
        continue;
      }
      problems.push(`${at}: metadata.openclaw.${key} is not a documented host key`);
      continue;
    }

    if (host !== "openclaw" || !requires || section !== "requires") {
      problems.push(`${at}: indented key outside metadata.openclaw.requires`);
      continue;
    }
    if (!OPENCLAW_REQUIRES_KEYS.includes(key)) {
      problems.push(`${at}: metadata.openclaw.requires.${key} is not a documented host key`);
      continue;
    }
    const list = flowList(raw);
    if (!list.ok) {
      problems.push(`${at}: metadata.openclaw.requires.${key} must be a flow list of strings`);
    } else if (Object.hasOwn(requires, key)) {
      problems.push(`${at}: metadata.openclaw.requires.${key} is repeated`);
    } else requires[key] = list.value;
  }

  return { problems, fields, body: lines.slice(end + 1).join("\n") };
}

/**
 * Problems with a host copy. The body and the shared frontmatter must match
 * skills/tote/SKILL.md. Only the documented host-only keys may differ.
 * `host` is `hermes` or `openclaw`.
 */
export function validateHostCopy(copyText, sharedText, host) {
  const problems = [];
  const shared = parseSkill(sharedText);
  const copy = parseHostSkill(copyText, host);
  problems.push(...copy.problems);
  for (const problem of shared.problems) problems.push(`shared skill: ${problem}`);
  if (copy.body !== shared.body) problems.push("body differs from skills/tote/SKILL.md");
  if (shared.problems.length > 0) return problems;

  for (const key of ["name", "description", "license", "compatibility", "allowed-tools"]) {
    if (copy.fields[key] !== shared.fields[key]) {
      problems.push(`${key} differs from skills/tote/SKILL.md`);
    }
  }
  const meta = copy.fields.metadata;
  if (!meta || typeof meta !== "object") {
    problems.push("metadata is required");
    return problems;
  }
  if (meta.version !== shared.fields.metadata.version) {
    problems.push("metadata.version differs from skills/tote/SKILL.md");
  }
  for (const key of Object.keys(meta)) {
    if (key !== "version" && key !== host) {
      problems.push(`metadata.${key} is not a documented host key`);
    }
  }
  if (!Object.hasOwn(meta, host)) problems.push(`metadata.${host} is required on this copy`);

  if (host === "openclaw") {
    for (const key of ["user-invocable", "disable-model-invocation"]) {
      const value = copy.fields[key];
      if (value !== undefined && value !== "true" && value !== "false") {
        problems.push(`${key} must be true or false`);
      }
    }
    if (copy.fields["command-dispatch"] !== undefined) {
      if (copy.fields["command-dispatch"] !== "tool")
        problems.push("command-dispatch must be tool");
      const tool = copy.fields["command-tool"];
      if (typeof tool !== "string" || tool.length === 0) {
        problems.push("command-tool is required when command-dispatch is tool");
      }
    }
    const always = meta.openclaw?.always;
    if (always !== undefined && always !== "true" && always !== "false") {
      problems.push("metadata.openclaw.always must be true or false");
    }
  }
  return problems;
}

/** The shared skills in this folder. */
export const SKILLS = ["tote"];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL(".", import.meta.url));
  let failed = false;
  for (const skill of SKILLS) {
    const problems = validateSkillDir(join(root, skill));
    for (const problem of problems) process.stderr.write(`skills/${skill}: ${problem}\n`);
    failed ||= problems.length > 0;
  }
  const sharedText = readFileSync(new URL("./tote/SKILL.md", import.meta.url), "utf8");
  for (const copy of HOST_COPIES) {
    const problems = validateHostCopy(readFileSync(copy.url, "utf8"), sharedText, copy.host);
    for (const problem of problems) process.stderr.write(`integrations/${copy.host}: ${problem}\n`);
    failed ||= problems.length > 0;
  }
  if (!failed) {
    process.stdout.write(`skills: ${String(SKILLS.length)} skill(s) valid\n`);
    process.stdout.write(
      `host copies: ${HOST_COPIES.map((copy) => copy.host).join(", ")} in sync\n`,
    );
  }
  process.exitCode = failed ? 1 : 0;
}
