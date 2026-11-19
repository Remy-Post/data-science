import { describe, expect, it } from "vitest";
import { BRANDS, companyName } from "./companyName";
import universe from "./__fixtures__/universe-names.json";
import { FIXTURES } from "../charts/fixtures";

describe("a straight apostrophe is the typographic one", () => {
  it("writes O’Reilly with a curly apostrophe, whichever way the source spells it and whether or not it is in capitals", () => {
    expect(companyName("O'REILLY AUTOMOTIVE, INC.")).toBe("O’Reilly Automotive, Inc.");
    expect(companyName("O REILLY AUTOMOTIVE INC")).toBe("O’Reilly Automotive Inc.");
    expect(companyName("O’Reilly Automotive, Inc.")).toBe("O’Reilly Automotive, Inc.");
    expect(companyName("Moody's Corp")).toBe("Moody’s Corp.");
    expect(companyName("O'REILLY AUTOMOTIVE").includes("'")).toBe(false);
  });
});

describe("companyName", () => {
  it("puts an upper-case SEC name in title case and keeps the legal suffix", () => {
    expect(companyName("CISCO SYSTEMS, INC.")).toBe("Cisco Systems, Inc.");
    expect(companyName("AXON ENTERPRISE, INC.")).toBe("Axon Enterprise, Inc.");
    expect(companyName("MERCADOLIBRE INC")).toBe("MercadoLibre Inc.");
  });
  it("drops the state or country SEC adds, with or without a space", () => {
    expect(companyName("APPLIED MATERIALS INC /DE")).toBe("Applied Materials Inc.");
    expect(companyName("QUALCOMM INC/DE")).toBe("Qualcomm Inc.");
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
    expect(companyName("AppLovin Corp.")).toBe("AppLovin Corp.");
  });
  it("leaves brands with an ampersand or a digit, and hyphens and apostrophes, sensible", () => {
    expect(companyName("AT&T INC")).toBe("AT&T Inc.");
    expect(companyName("3M CO")).toBe("3M Co.");
    expect(companyName("O'REILLY AUTOMOTIVE, INC.")).toBe("O’Reilly Automotive, Inc.");
    expect(companyName("COCA-COLA CO")).toBe("Coca-Cola Co.");
  });
  it("spells the brands a rule cannot recover (a small map drawn from the universe)", () => {
    expect(companyName("COREWEAVE, INC.")).toBe("CoreWeave, Inc.");
    expect(companyName("CROWDSTRIKE HOLDINGS, INC.")).toBe("CrowdStrike Holdings, Inc.");
    expect(companyName("PAYPAL HOLDINGS, INC.")).toBe("PayPal Holdings, Inc.");
    expect(companyName("DOORDASH, INC.")).toBe("DoorDash, Inc.");
    expect(companyName("APPLOVIN CORP")).toBe("AppLovin Corp.");
    expect(companyName("COSTAR GROUP, INC.")).toBe("CoStar Group, Inc.");
    expect(companyName("DEXCOM INC")).toBe("DexCom Inc.");
    expect(companyName("ASTRAZENECA PLC")).toBe("AstraZeneca PLC");
    expect(companyName("PEPSICO INC")).toBe("PepsiCo Inc.");
    expect(companyName("NVIDIA CORP")).toBe("NVIDIA Corp.");
    expect(companyName("KLA CORP")).toBe("KLA Corp.");
    expect(companyName("CSX CORP")).toBe("CSX Corp.");
    expect(companyName("IDEXX LABORATORIES INC /DE")).toBe("IDEXX Laboratories Inc.");
    expect(companyName("ASML HOLDING NV")).toBe("ASML Holding NV");
  });
  it("joins the names SEC writes apart, and drops a registration written with spaces", () => {
    expect(companyName("AMAZON COM INC")).toBe("Amazon.com Inc.");
    expect(companyName("O REILLY AUTOMOTIVE INC")).toBe("O’Reilly Automotive Inc.");
    expect(companyName("VERTEX PHARMACEUTICALS INC / MA")).toBe("Vertex Pharmaceuticals Inc.");
    expect(companyName("COSTCO WHOLESALE CORP /NEW")).toBe("Costco Wholesale Corp.");
    expect(companyName("THOMSON REUTERS CORP /CAN/")).toBe("Thomson Reuters Corp.");
  });
  it("writes the legal forms in one style: Inc., Corp., Co., Ltd. with a full stop, PLC in capitals, whatever the source wrote", () => {
    expect(companyName("Baker Hughes Co")).toBe("Baker Hughes Co.");
    expect(companyName("AMERICAN ELECTRIC POWER CO INC")).toBe("American Electric Power Co. Inc.");
    expect(companyName("Palo Alto Networks Inc")).toBe("Palo Alto Networks Inc.");
    expect(companyName("Teradyne, Inc")).toBe("Teradyne, Inc.");
    expect(companyName("Seagate Technology Holdings plc")).toBe("Seagate Technology Holdings PLC");
    expect(companyName("Walmart Inc.")).toBe("Walmart Inc.");
    // A form in the middle of a name is not a legal form.
    expect(companyName("Inc Holdings Group")).toBe("Inc Holdings Group");
  });
  it("puts a shouted word in title case inside a name that already has lower case", () => {
    expect(companyName("INSMED Inc")).toBe("Insmed Inc.");
    expect(companyName("COCA-COLA EUROPACIFIC PARTNERS plc")).toBe("Coca-Cola Europacific Partners PLC");
    // Acronyms of up to four letters stay.
    expect(companyName("KLA Corp")).toBe("KLA Corp.");
    expect(companyName("NXP Semiconductors N.V.")).toBe("NXP Semiconductors N.V.");
    expect(companyName("GE HealthCare Technologies Inc.")).toBe("GE HealthCare Technologies Inc.");
  });
  it("spells PACCAR and Take-Two as their owners do", () => {
    expect(companyName("PACCAR INC")).toBe("PACCAR Inc.");
    expect(companyName("TAKE TWO INTERACTIVE SOFTWARE INC")).toBe("Take-Two Interactive Software Inc.");
  });
  it("runs the whole universe through the one helper, and the result is the snapshot to review", () => {
    // config/universe.csv's `company` column (110 names), copied to __fixtures__/universe-names.json. When a name changes here, read it.
    expect(universe.map((raw: string) => `${raw}  =>  ${companyName(raw)}`)).toMatchSnapshot();
  });
  it("leaves nothing of the SEC form in any name of the universe", () => {
    // The `company` column of config/universe.csv (110 names), copied to __fixtures__/universe-names.json.
    const names: string[] = universe;
    expect(names.length).toBeGreaterThan(100);
    for (const raw of names) {
      const name = companyName(raw);
      expect(name, raw).not.toMatch(/\//);
      // One style for the legal forms: never a bare Inc, Corp, Co or Ltd at the end, and never plc in lower case.
      expect(name, raw).not.toMatch(/\b(Inc|Corp|Co|Ltd)$/);
      expect(name, raw).not.toMatch(/\bplc\b/);
      // A name written in capitals has lower case now, unless it is all brands and acronyms.
      if (raw === raw.toUpperCase()) expect(name, raw).toMatch(/[a-z]/);
      // No word of the brand map is left in capitals under another spelling.
      for (const word of name.split(/[\s,]+/)) expect(Object.keys(BRANDS).includes(word) && BRANDS[word] !== word, `${raw} -> ${name}`).toBe(false);
    }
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
