// Virtual scrolling divides a scroller into rows without measuring the DOM: the
// offset table and the row lookup are what keep a jump landing where it should.
import { describe, expect, it } from "vitest";
import { offsetTable, rowAtOffset } from "../src/virtual-lines.ts";

describe("offsetTable", () => {
  it("uses the line height for rows that never wrap", () => {
    expect(offsetTable(3, [], false, 20)).toEqual([0, 20, 40, 60]);
  });

  it("uses the measured height of each wrapped row", () => {
    expect(offsetTable(3, [20, 60, 40], true, 20)).toEqual([0, 20, 80, 120]);
  });

  it("estimates unmeasured wrapped rows from the average measured one", () => {
    // Two measured rows average 50; the third (not yet measured) is estimated.
    expect(offsetTable(3, [40, 60], true, 20)).toEqual([0, 40, 100, 150]);
  });

  it("falls back to the line height before anything is measured", () => {
    expect(offsetTable(2, [], true, 18)).toEqual([0, 18, 36]);
  });
});

describe("rowAtOffset", () => {
  const sums = offsetTable(3, [20, 60, 40], true, 20); // tops: 0, 20, 80

  it("returns the row whose top is at or above the offset", () => {
    expect(rowAtOffset(sums, 3, 0)).toBe(0);
    expect(rowAtOffset(sums, 3, 19)).toBe(0);
    expect(rowAtOffset(sums, 3, 20)).toBe(1);
    expect(rowAtOffset(sums, 3, 79)).toBe(1);
    expect(rowAtOffset(sums, 3, 80)).toBe(2);
    expect(rowAtOffset(sums, 3, 9999)).toBe(2);
  });

  it("clamps a negative offset to the first row", () => {
    expect(rowAtOffset(sums, 3, -50)).toBe(0);
  });
});