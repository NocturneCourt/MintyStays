import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  importListingsFromSource: vi.fn().mockResolvedValue([]),
  end: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/db/client", () => ({ sql: { end: mocks.end } }));
vi.mock("@/lib/sources/importListings", () => ({
  importListingsFromSource: mocks.importListingsFromSource,
}));

const originalArgv = process.argv;
const originalExitCode = process.exitCode;
afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = originalExitCode;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("manual import command", () => {
  it.each([
    ["production", undefined, [], true, "src/db/seed/minty-launch-city.json"],
    [undefined, "production", [], true, "src/db/seed/minty-launch-city.json"],
    ["production", undefined, ["--"], true, "src/db/seed/minty-launch-city.json"],
    ["production", undefined, ["reviewed.json"], false, "reviewed.json"],
    [undefined, "production", ["--", "reviewed.json"], false, "reviewed.json"],
    ["development", undefined, [], false, "src/db/seed/minty-launch-city.json"],
  ])(
    "routes environment %s/%s with args %j",
    async (nodeEnv, railwayEnv, args, requireNewCity, path) => {
      vi.resetModules();
      vi.stubEnv("NODE_ENV", nodeEnv);
      vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", railwayEnv);
      vi.stubEnv("LAUNCH_CITY_SLUG", "fixture-city");
      process.argv = ["node", "runManualImport.ts", ...args];
      vi.spyOn(console, "log").mockImplementation(() => undefined);

      await import("@/db/seed/runManualImport");
      await vi.waitFor(() => expect(mocks.end).toHaveBeenCalledOnce());
      expect(mocks.importListingsFromSource).toHaveBeenCalledWith(
        expect.anything(),
        { citySlug: "fixture-city", path: expect.stringContaining(path) },
        { requireNewCity },
      );
      expect(console.log).toHaveBeenCalledWith(
        requireNewCity
          ? "Skipped default seed for fixture-city: city already exists."
          : "Imported 0 listings for fixture-city",
      );
      expect(process.exitCode).toBe(originalExitCode);
    },
  );

  it("reports a successful first production bootstrap as imported", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LAUNCH_CITY_SLUG", "fixture-city");
    process.argv = ["node", "runManualImport.ts"];
    mocks.importListingsFromSource.mockResolvedValueOnce([{ id: "fixture-listing" }]);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    await import("@/db/seed/runManualImport");
    await vi.waitFor(() => expect(mocks.end).toHaveBeenCalledOnce());
    expect(console.log).toHaveBeenCalledWith("Imported 1 listings for fixture-city");
    expect(process.exitCode).toBe(originalExitCode);
  });

  it("still reports real import failures and exits unsuccessfully", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    process.argv = ["node", "runManualImport.ts"];
    const failure = new Error("Invalid seed data");
    mocks.importListingsFromSource.mockRejectedValueOnce(failure);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    await import("@/db/seed/runManualImport");
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith(failure));
    expect(mocks.end).toHaveBeenCalledOnce();
    expect(console.log).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});
