import { describe, expect, it } from "vitest";
import { formatAppVersion } from "@/lib/appVersion";

describe("formatAppVersion", () => {
  it("shows the Plus revision after the upstream base version", () => {
    expect(formatAppVersion("4.0.53+1")).toBe("4.0.53.1");
    expect(formatAppVersion("v4.0.54+2")).toBe("4.0.54.2");
  });

  it("keeps versions that do not use build metadata unchanged", () => {
    expect(formatAppVersion("4.0.53")).toBe("4.0.53");
    expect(formatAppVersion("4.0.59")).toBe("4.0.59");
    expect(formatAppVersion("4.0.65+1")).toBe("4.0.65.1");
    expect(formatAppVersion("v4.0.65+1")).toBe("4.0.65.1");
    expect(formatAppVersion("4.0.65+2")).toBe("4.0.65.2");
    expect(formatAppVersion("4.0.65+3")).toBe("4.0.65.3");
    expect(formatAppVersion("4.0.65+4")).toBe("4.0.65.4");
    expect(formatAppVersion("4.0.65+6")).toBe("4.0.65.6");
    expect(formatAppVersion("v4.0.59")).toBe("4.0.59");
  });
});
