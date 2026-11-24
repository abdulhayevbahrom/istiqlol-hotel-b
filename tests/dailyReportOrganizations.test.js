const test = require("node:test");
const assert = require("node:assert/strict");
const { groupDailyGuestRows } = require("../controllers/reports.controller");

const row = (fullName, organization, amount = 100) => ({
  roomId: "room-1", roomNumber: "101", korpus: "A", floor: 1,
  fullName, organization, guestCount: 1, dailyRate: amount,
  openingPrepayment: 0, openingDebt: amount,
  cash: amount, card: 0, transfer: 0,
  closingPrepayment: 0, closingDebt: amount,
});

test("organization table excludes ordinary guests sharing the same room and their balances", () => {
  const guests = [row("Oddiy mehmon", "", 500), row("Ali", " Tashkilot A "), row("Vali", "Tashkilot A", 200), row("Bo'sh tashkilot", "   ")];
  const result = groupDailyGuestRows(guests, { byOrganization: true });
  assert.equal(result.length, 1);
  assert.equal(result[0].organization, "Tashkilot A");
  assert.equal(result[0].fullName, "Ali\nVali");
  assert.equal(result[0].guestCount, 2);
  for (const field of ["dailyRate", "openingDebt", "cash", "closingDebt"]) {
    assert.equal(result[0][field], 300);
  }
  assert.equal(guests[1].organization, " Tashkilot A ");
});

test("different organizations in a shared room stay separate in the organization table", () => {
  const guests = [row("Ali", "Tashkilot A"), row("Vali", "Tashkilot B")];
  const result = groupDailyGuestRows(guests, { byOrganization: true });
  assert.deepEqual(result.map((guest) => guest.organization), ["Tashkilot A", "Tashkilot B"]);
  const original = groupDailyGuestRows(guests);
  assert.equal(original.length, 1);
  assert.equal(original[0].guestCount, 2);
  assert.equal(original[0].cash, 200);
});

test("organization table is empty when no guest has an organization", () => {
  assert.deepEqual(groupDailyGuestRows([row("Ali", undefined), row("Vali", " ")], { byOrganization: true }), []);
});

test("ordinary table excludes organization guests before room totals are calculated", () => {
  const guests = [row("Oddiy mehmon", "", 500), row("Ali", "Tashkilot A", 900), row("Vali", "   ", 200)];
  const ordinary = groupDailyGuestRows(guests, { ordinaryOnly: true });
  assert.equal(ordinary.length, 1);
  assert.equal(ordinary[0].fullName, "Oddiy mehmon\nVali");
  assert.equal(ordinary[0].guestCount, 2);
  for (const field of ["dailyRate", "openingDebt", "cash", "closingDebt"]) {
    assert.equal(ordinary[0][field], 700);
  }
  const organizations = groupDailyGuestRows(guests, { byOrganization: true });
  assert.equal(organizations[0].cash, 900);
  assert.equal(groupDailyGuestRows(guests)[0].cash, 1600);
});

test("ordinary table is empty when a room only contains organization guests", () => {
  assert.deepEqual(groupDailyGuestRows([row("Ali", "Tashkilot A")], { ordinaryOnly: true }), []);
});

test("guests without an organization field belong to the ordinary table", () => {
  const ordinary = groupDailyGuestRows([row("Ali", undefined), row("Vali", null)], { ordinaryOnly: true });
  assert.equal(ordinary[0].guestCount, 2);
  assert.equal(ordinary[0].dailyRate, 200);
});
