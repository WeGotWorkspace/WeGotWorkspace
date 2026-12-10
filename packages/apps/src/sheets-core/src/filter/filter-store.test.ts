// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  SHEET_FILTER_STORAGE_KEY,
  getSheetFilterVersion,
  readSheetFilter,
  resetSheetFilterMemory,
  subscribeSheetFilters,
  writeSheetFilter,
} from "./filter-store";

describe("filter store", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetSheetFilterMemory();
  });
  it("tells the find bar of every write, with a changing version", () => {
    let heard = 0;
    const off = subscribeSheetFilters(() => (heard += 1));
    const before = getSheetFilterVersion();
    writeSheetFilter("room-a", "s1", { excluded: { c1: ["x"] } });
    off();
    expect(heard).toBe(1);
    expect(getSheetFilterVersion()).not.toBe(before);
  });
  it("survives a refresh, per document and sheet", () => {
    writeSheetFilter("room-a", "s1", { excluded: { c1: ["x"] } });
    resetSheetFilterMemory();
    expect(readSheetFilter("room-a", "s1")).toEqual({ excluded: { c1: ["x"] } });
    expect(readSheetFilter("room-a", "s2")).toBeNull();
    expect(readSheetFilter("room-b", "s1")).toBeNull();
  });
  it("removing the filter removes the entry", () => {
    writeSheetFilter("room-a", "s1", { excluded: {} });
    writeSheetFilter("room-a", "s1", null);
    expect(window.localStorage.getItem(SHEET_FILTER_STORAGE_KEY)).toBe("{}");
  });
  it("without a document key it stays in the tab and is not stored", () => {
    writeSheetFilter("", "s1", { excluded: { c1: ["x"] } });
    expect(readSheetFilter("", "s1")).toEqual({ excluded: { c1: ["x"] } });
    expect(window.localStorage.getItem(SHEET_FILTER_STORAGE_KEY)).toBeNull();
  });
  it("ignores a damaged store", () => {
    window.localStorage.setItem(SHEET_FILTER_STORAGE_KEY, "{not json");
    expect(readSheetFilter("room-a", "s1")).toBeNull();
  });
});
