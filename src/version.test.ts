import { describe, expect, it } from "vitest";

import { APP_VERSION } from "./version";

describe("APP_VERSION", () => {
  it("uses a semantic version", () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
