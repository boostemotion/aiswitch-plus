import { describe, expect, it } from "vitest";
import { isUpstreamReleaseAvailable } from "./updater";

describe("isUpstreamReleaseAvailable", () => {
  it("only reports a newer stable upstream release", () => {
    expect(
      isUpstreamReleaseAvailable({
        trackedVersion: "3.18.0",
        latestVersion: "3.19.0",
        releaseUrl:
          "https://github.com/farion1231/cc-switch/releases/tag/v3.19.0",
      }),
    ).toBe(true);
  });

  it("does not report an equal or older upstream release", () => {
    expect(
      isUpstreamReleaseAvailable({
        trackedVersion: "3.18.0",
        latestVersion: "3.18.0",
        releaseUrl:
          "https://github.com/farion1231/cc-switch/releases/tag/v3.18.0",
      }),
    ).toBe(false);
  });
});
