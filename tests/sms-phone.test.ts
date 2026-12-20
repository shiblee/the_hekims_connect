import { test } from "node:test";
import assert from "node:assert/strict";
import { indianMobile, maskPhone } from "../src/lib/phone";

test("stored phones become the 10-digit mobile the SMS gateway wants", () => {
  assert.equal(indianMobile("9876543210"), "9876543210");
  assert.equal(indianMobile("98765 43210"), "9876543210");
  assert.equal(indianMobile("+91 98765-43210"), "9876543210");
  assert.equal(indianMobile("919876543210"), "9876543210");
  assert.equal(indianMobile("09876543210"), "9876543210");
});

test("numbers that aren't Indian mobiles are refused", () => {
  assert.equal(indianMobile("12345"), null);
  assert.equal(indianMobile("5876543210"), null); // mobiles start 6–9
  assert.equal(indianMobile("+44 7700 900123"), null);
  assert.equal(indianMobile(""), null);
});

test("logs show only the last four digits", () => {
  assert.equal(maskPhone("+91 98765 43210"), "••••••3210");
  assert.equal(maskPhone("12"), "••••");
});
