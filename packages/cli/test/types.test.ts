import { describe, expectTypeOf, it } from "vitest";
import type { CliOptions, ExitCode, RunCli } from "../src/index.js";

describe("@tote/cli public types", () => {
  it("runCli resolves to a documented exit code", () => {
    expectTypeOf<Awaited<ReturnType<RunCli>>>().toEqualTypeOf<ExitCode>();
  });

  it("printing a resolved continue_url off a TTY needs an explicit flag", () => {
    expectTypeOf<CliOptions["showHandoff"]>().toEqualTypeOf<boolean>();
  });
});
