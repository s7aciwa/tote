// prepublishOnly guard for the published packages (scripts/release.md). Only pnpm applies
// publishConfig (exports and bin pointing at dist/) and rewrites workspace: dependencies,
// so `npm publish` would ship a package that points at TypeScript source it does not
// contain. This stops that publish with a clear message.
const agent = process.env.npm_config_user_agent ?? "";
if (!agent.startsWith("pnpm/")) {
  console.error(
    "Publish this package with pnpm, not npm: only pnpm applies publishConfig and rewrites workspace: dependencies. See scripts/release.md.",
  );
  process.exit(1);
}
