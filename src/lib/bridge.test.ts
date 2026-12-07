import { describe, expect, it } from "vitest";

import { chunk, groupByKeys, normName, parsePackageCalls, pickPackageId } from "./bridge";

describe("bridge helpers", () => {
  it("parsePackageCalls", () => {
    expect(parsePackageCalls("4")).toEqual({ calls_mode: "limited", included_calls: 4 });
    expect(parsePackageCalls("ულიმიტო")).toEqual({ calls_mode: "unlimited", included_calls: null });
    expect(parsePackageCalls("მხოლოდ სამუშაო დროს")).toEqual({
      calls_mode: "working_hours",
      included_calls: null,
    });
    expect(parsePackageCalls(null)).toEqual({ calls_mode: null, included_calls: null });
    expect(parsePackageCalls("რაღაც")).toEqual({ calls_mode: null, included_calls: null });
  });
  it("normName", () => {
    expect(normName(" შპს  ნიკორა, ")).toBe(normName("შპს ნიკორა"));
  });
  it("pickPackageId", () => {
    const p = [
      { id: "1", code: "economy", name: "ეკონომი" },
      { id: "2", code: null, name: "სტანდარტი" },
      { id: "3", code: "PREMIUM", name: "პრემიუმი" },
    ];
    expect(pickPackageId(p, "economy")).toBe("1");
    expect(pickPackageId(p, "standard")).toBe("2");
    expect(pickPackageId(p, "premium")).toBe("3");
    expect(pickPackageId(p, "x")).toBeNull();
  });
  it("groupByKeys", () => {
    const g = groupByKeys([{ a: 1 }, { a: 2, b: 3 }, { a: 4 }]);
    expect(g.length).toBe(2);
    expect(g.find((x) => x.length === 2)).toEqual([{ a: 1 }, { a: 4 }]);
  });
  it("chunk", () => {
    expect(chunk([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
  });
});
