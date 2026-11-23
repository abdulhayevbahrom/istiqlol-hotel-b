const statuses = ["bosh", "band", "tozalash", "remont"];
const korpusValues = ["A", "B"];

const websitePricesSchema = {
  type: "object",
  additionalProperties: false,
  required: ["oddiy", "chetEllik"],
  properties: {
    oddiy: { type: ["number", "null"], minimum: 0 },
    chetEllik: { type: ["number", "null"], minimum: 0 },
  },
};

const createRoomSchema = {
  type: "object",
  additionalProperties: false,
  required: ["roomNumber", "floor", "capacity", "category", "prices"],
  properties: {
    roomNumber: { type: "string", minLength: 1 },
    floor: { type: "number", minimum: 1 },
    korpus: { type: "string", enum: korpusValues },
    capacity: { type: "number", minimum: 1 },
    category: { type: "string", minLength: 1, maxLength: 80 },
    prices: {
      type: "object",
      additionalProperties: false,
      required: ["oddiy", "chetEllik"],
      properties: {
        oddiy: { type: "number", minimum: 0 },
        chetEllik: { type: "number", minimum: 0 },
      },
    },
    websitePrices: websitePricesSchema,
    description: { type: "string" },
    status: { type: "string", enum: statuses },
    repairReason: { type: "string", minLength: 1, maxLength: 500 },
  },
};

const updateRoomSchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    roomNumber: { type: "string", minLength: 1 },
    floor: { type: "number", minimum: 1 },
    korpus: { type: "string", enum: korpusValues },
    capacity: { type: "number", minimum: 1 },
    category: { type: "string", minLength: 1, maxLength: 80 },
    prices: {
      type: "object",
      additionalProperties: false,
      properties: {
        oddiy: { type: "number", minimum: 0 },
        chetEllik: { type: "number", minimum: 0 },
      },
    },
    websitePrices: websitePricesSchema,
    description: { type: "string" },
    status: { type: "string", enum: statuses },
    repairReason: { type: "string", minLength: 1, maxLength: 500 },
  },
};

const roomIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: { type: "string", pattern: "^[0-9a-fA-F]{24}$" },
  },
};

module.exports = {
  createRoomSchema,
  updateRoomSchema,
  roomIdParamsSchema,
};
