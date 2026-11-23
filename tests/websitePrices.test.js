const test = require("node:test");
const assert = require("node:assert/strict");
const Room = require("../model/Room");
const Guest = require("../model/Guest");
const Setting = require("../model/Setting");
const confirmation = require("../utils/publicBookingConfirmation");
const { getWebsitePrices } = require("../utils/websitePrices");
const validate = require("../middleware/validate.middleware");
const { updateRoomSchema } = require("../validations/room.validation");
const { parseRoomMultipartBody } = require("../middleware/roomImageUpload.middleware");
const originalEmail = confirmation.sendBookingConfirmationEmail;
confirmation.sendBookingConfirmationEmail = async () => ({ sent: false });
const { getPublicRooms, createPublicBooking } = require("../controllers/publicBooking.controller");
confirmation.sendBookingConfirmationEmail = originalEmail;
const { getPublicRoomCategories } = require("../controllers/setting.controller");
const result = () => ({
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
});
const query = (value) => ({
  select() { return this; }, sort() { return this; }, populate() { return this; },
  lean: async () => value,
});
const room = {
  _id: "507f1f77bcf86cd799439011", category: "standart", capacity: 2,
  roomNumber: "101", floor: 1, korpus: "A", status: "bosh", images: [],
  prices: { oddiy: 300000, chetEllik: 400000 },
  websitePrices: { oddiy: 350000, chetEllik: 450000 },
};
const settings = { roomCategories: ["standart"], roomCategoryImages: [] };

test("website rates fall back separately and preserve explicit zero", () => {
  assert.deepEqual(getWebsitePrices({ prices: room.prices }), room.prices);
  assert.deepEqual(getWebsitePrices({ ...room, websitePrices: { oddiy: 0, chetEllik: null } }), {
    oddiy: 0, chetEllik: 400000,
  });
  assert.deepEqual(getWebsitePrices(room), room.websitePrices);
  assert.equal(room.prices.oddiy, 300000);
});

test("multipart website rates survive validation, including a cleared rate", () => {
  const req = { body: { websitePrices: JSON.stringify({ oddiy: 350000, chetEllik: null }) } };
  const res = result();
  let passed = false;
  parseRoomMultipartBody(req, res, () => {
    validate(updateRoomSchema)(req, res, () => { passed = true; });
  });
  assert.equal(passed, true);
  assert.deepEqual(req.body.websitePrices, { oddiy: 350000, chetEllik: null });
  const invalid = result();
  validate(updateRoomSchema)({ body: { websitePrices: { oddiy: -1, chetEllik: 0 } } }, invalid, () => assert.fail());
  assert.equal(invalid.code, 400);
});

test("room model stores separate prices and rejects negative website rates", () => {
  const doc = new Room(room);
  assert.equal(doc.validateSync(), undefined);
  assert.equal(doc.prices.oddiy, 300000);
  assert.equal(doc.websitePrices.oddiy, 350000);
  doc.websitePrices.oddiy = -1;
  assert.ok(doc.validateSync().errors["websitePrices.oddiy"]);
});

test("public room list and category minimums use website prices", async (t) => {
  t.mock.method(Room, "find", () => query([room]));
  t.mock.method(Setting, "findOne", () => query(settings));
  const rooms = result();
  await getPublicRooms({}, rooms);
  assert.equal(rooms.code, 200);
  assert.deepEqual(rooms.body.innerData[0].prices, room.websitePrices);
  const categories = result();
  await getPublicRoomCategories({}, categories);
  assert.equal(categories.body.innerData[0].minLocalPrice, 350000);
  assert.equal(categories.body.innerData[0].minForeignPrice, 450000);
});

for (const [guestType, rate] of [["uzb", 350000], ["chetellik", 450000]]) {
  test(`public booking stores website daily rate and total for ${guestType}`, async (t) => {
    let saved;
    t.mock.method(Room, "find", () => query([room]));
    t.mock.method(Setting, "findOne", () => query(settings));
    t.mock.method(Guest, "find", (filter) => query(filter._id ? [{ ...saved[0], _id: "guest-1", room }] : []));
    t.mock.method(Guest, "insertMany", async (docs) => {
      saved = docs;
      return docs.map((doc) => ({ ...doc, _id: "guest-1" }));
    });
    const start = new Date();
    start.setUTCDate(start.getUTCDate() + 10);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 2);
    const req = {
      body: {
        firstname: "Ali", lastname: "Valiyev", email: "ali@example.com", phone: "+998900000000",
        checkIn: start.toISOString().slice(0, 10), checkOut: end.toISOString().slice(0, 10),
        roomType: "standart", guests: 2, guestType,
        roomSelections: [{ category: "standart", capacity: 2, count: 1, rate }],
      },
      app: { get: () => null },
    };
    const res = result();
    await createPublicBooking(req, res);
    assert.equal(res.code, 201, res.body.message);
    assert.equal(saved[0].dailyRate, rate);
    assert.equal(saved[0].totalAmount, rate * 2);
    assert.equal(saved[0].source, "website");
    req.body.roomSelections[0].rate = 300000;
    const stale = result();
    saved = undefined;
    await createPublicBooking(req, stale);
    assert.equal(stale.code, 400);
    assert.equal(saved, undefined);
  });
}
