import { describe, expect, it } from "vitest";
import {
  compileActionPattern,
  isValidAction,
  isValidActionPattern,
  matchesAction,
  MAX_ACTION_LENGTH,
} from "../../src/action.js";

describe("isValidAction", () => {
  it.each(["employee", "employee.read", "payroll.run_monthly", "a-b.c_d.e1", "x.y.z.w"])(
    "accepts %s",
    (action) => {
      expect(isValidAction(action)).toBe(true);
    },
  );

  it.each([
    ["empty", ""],
    ["uppercase", "Employee.read"],
    ["camelCase", "employee.readAll"],
    ["leading dot", ".employee"],
    ["trailing dot", "employee."],
    ["double dot", "employee..read"],
    ["space", "employee. read"],
    ["wildcard", "employee.*"],
    ["bare wildcard", "*"],
    ["slash", "employee/read"],
    ["unicode", "employée.read"],
    ["too long", "a".repeat(MAX_ACTION_LENGTH + 1)],
  ])("rejects %s", (_label, action) => {
    expect(isValidAction(action)).toBe(false);
  });

  it.each([undefined, null, 42, {}, ["employee.read"]])("rejects non-string %j", (value) => {
    expect(isValidAction(value)).toBe(false);
  });

  it("accepts an action at the maximum length", () => {
    expect(isValidAction("a".repeat(MAX_ACTION_LENGTH))).toBe(true);
    expect(isValidActionPattern(`${"a".repeat(MAX_ACTION_LENGTH - 2)}.*`)).toBe(true);
    expect(isValidActionPattern(`${"a".repeat(MAX_ACTION_LENGTH - 1)}.*`)).toBe(false);
  });
});

describe("isValidActionPattern", () => {
  it.each(["*", "employee", "employee.read", "employee.*", "employee.salary.*"])(
    "accepts %s",
    (pattern) => {
      expect(isValidActionPattern(pattern)).toBe(true);
    },
  );

  it.each([
    ["empty", ""],
    ["wildcard in the middle", "employee.*.read"],
    ["partial wildcard", "employee.re*"],
    ["leading wildcard", "*.read"],
    ["double wildcard", "**"],
    ["wildcard without dot", "employee*"],
    ["uppercase", "Employee.*"],
    ["too long", `${"a".repeat(MAX_ACTION_LENGTH)}.*`],
  ])("rejects %s", (_label, pattern) => {
    expect(isValidActionPattern(pattern)).toBe(false);
  });

  it("rejects non-strings", () => {
    expect(isValidActionPattern(undefined)).toBe(false);
    expect(isValidActionPattern(1)).toBe(false);
  });
});

describe("matchesAction", () => {
  const cases: [pattern: string, action: string, expected: boolean][] = [
    ["*", "employee.read", true],
    ["*", "x", true],
    ["employee.read", "employee.read", true],
    ["employee.read", "employee.readx", false],
    ["employee.read", "employee", false],
    ["employee.*", "employee.read", true],
    ["employee.*", "employee.salary.read", true],
    ["employee.*", "employee", false],
    ["employee.*", "employees.read", false],
    ["employee.*", "payroll.employee.read", false],
    ["employee.salary.*", "employee.salary.read", true],
    ["employee.salary.*", "employee.read", false],
  ];

  it.each(cases)("%s vs %s is %s", (pattern, action, expected) => {
    expect(matchesAction(compileActionPattern(pattern), action)).toBe(expected);
  });
});
