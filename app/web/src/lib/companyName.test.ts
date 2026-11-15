import { describe, expect, it } from "vitest";
import { companyName } from "./companyName";
import { FIXTURES } from "../charts/fixtures";

describe("companyName", () => {
  it("puts an upper-case SEC name in title case and keeps the legal suffix", () => {
    expect(companyName("CISCO SYSTEMS, INC.")).toBe("Cisco Systems, Inc.");
    expect(companyName("AXON ENTERPRISE, INC.")).toBe("Axon Enterprise, Inc.");
    expect(companyName("MERCADOLIBRE INC")).toBe("Mercadolibre Inc");
  });
  it("drops the state or country SEC adds, with or without a space", () => {
    expect(companyName("APPLIED MATERIALS INC /DE")).toBe("Applied Materials Inc");
    expect(companyName("QUALCOMM INC/DE")).toBe("Qualcomm Inc");
    expect(companyName("CHARTER COMMUNICATIONS, INC. /MO/")).toBe("Charter Communications, Inc.");
    expect(companyName("ARM HOLDINGS PLC /UK")).toBe("Arm Holdings PLC");
  });
  it("keeps legal forms that are written in capitals", () => {
    expect(companyName("EXAMPLE HOLDINGS LLC")).toBe("Example Holdings LLC");
    expect(companyName("NEBIUS GROUP N.V.")).toBe("Nebius Group N.V.");
  });
  it("leaves a name that already has lower case alone", () => {
    expect(companyName("Nebius Group N.V.")).toBe("Nebius Group N.V.");
    expect(companyName("CoreWeave, Inc.")).toBe("CoreWeave, Inc.");
    expect(companyName("AppLovin Corp")).toBe("AppLovin Corp");
  });
  it("leaves brands with an ampersand or a digit, and hyphens and apostrophes, sensible", () => {
    expect(companyName("AT&T INC")).toBe("AT&T Inc");
    expect(companyName("3M CO")).toBe("3M Co");
    expect(companyName("O'REILLY AUTOMOTIVE, INC.")).toBe("O'Reilly Automotive, Inc.");
    expect(companyName("COCA-COLA CO")).toBe("Coca-Cola Co");
  });
  it("copes with nothing", () => {
    expect(companyName(null)).toBe("");
    expect(companyName(undefined)).toBe("");
    expect(companyName("  ")).toBe("");
  });
  it("leaves no raw SEC suffix or all-capitals name in the real payload", () => {
    for (const r of FIXTURES.live.reports) {
      const name = companyName(r.company);
      expect(name).not.toMatch(/\/[A-Z]{2,3}\/?$/);
      expect(name).toMatch(/[a-z]/);
    }
  });
});
