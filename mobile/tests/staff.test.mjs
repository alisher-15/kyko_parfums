import assert from "node:assert/strict";
import { test } from "node:test";
import { CUSTOMER_ROLES, isStaff, roleChoices } from "../src/lib/staff.ts";

const ALL = ["retail", "wholesale", "bulk_wholesale", "admin", "cashier", "warehouse"];

test("a customer's card offers only the customer roles", () => {
  for (const role of CUSTOMER_ROLES) {
    const choices = roleChoices(role, ALL);
    assert.deepEqual(choices, ["retail", "wholesale", "bulk_wholesale"]);
    assert.equal(choices.some(isStaff), false);
  }
});

test("a staff member's card offers every role", () => {
  for (const role of ["admin", "cashier", "warehouse"]) {
    assert.deepEqual(roleChoices(role, ALL), ALL);
  }
});
