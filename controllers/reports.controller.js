const moment = require("moment-timezone");
const Guest = require("../model/Guest");
const Expense = require("../model/Expense");
const Room = require("../model/Room");
const Employee = require("../model/Employee");
const Service = require("../model/Service");
const VipRequest = require("../model/VipRequest");
const HallBooking = require("../model/HallBooking");
const response = require("../utils/response");
const { getDailyRateForDay, getLodgingTotal } = require("../utils/guestDailyRates");
const { getRoomAt } = require("../utils/guestRoomStays");

const TIMEZONE = process.env.APP_TIMEZONE || "Asia/Tashkent";
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const escapeRegex = (value) =>
  String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getReportDay = (dateQuery) => {
  const value = String(dateQuery || "");
  if (!DATE_PATTERN.test(value)) return null;

  const day = moment.tz(value, "YYYY-MM-DD", true, TIMEZONE);
  return day.isValid() && day.format("YYYY-MM-DD") === value ? day : null;
};

const getMonthBase = (monthQuery) => {
  if (MONTH_PATTERN.test(String(monthQuery || ""))) {
    return moment.tz(`${monthQuery}-01`, "YYYY-MM-DD", TIMEZONE).startOf("month");
  }
  return moment.tz(TIMEZONE).startOf("month");
};

const getReportRange = ({ from, to, month }) => {
  if (from || to) {
    if (!DATE_PATTERN.test(String(from || "")) || !DATE_PATTERN.test(String(to || ""))) {
      return null;
    }

    const start = moment.tz(from, "YYYY-MM-DD", true, TIMEZONE).startOf("day");
    const end = moment.tz(to, "YYYY-MM-DD", true, TIMEZONE).endOf("day");
    if (!start.isValid() || !end.isValid() || end.isBefore(start)) return null;
    return { start, end, label: `${start.format("YYYY-MM-DD")} - ${end.format("YYYY-MM-DD")}` };
  }

  const base = getMonthBase(month);
  return {
    start: base.clone().startOf("month"),
    end: base.clone().endOf("month"),
    label: base.format("YYYY-MM"),
  };
};

const normalizePaymentType = (type) => {
  const value = String(type || "").toLowerCase().trim();
  if (value === "cash") return "naqd";
  if (["transfer", "bank"].includes(value)) return "bank";
  return value;
};

const compareRoomRows = (a, b) => {
  const korpusA = String(a?.korpus || "").trim();
  const korpusB = String(b?.korpus || "").trim();
  const korpusCompare = korpusA.localeCompare(korpusB, "uz", {
    numeric: true,
    sensitivity: "base",
  });
  if (korpusCompare !== 0) return korpusCompare;

  const roomA = String(a?.roomNumber || "").trim();
  const roomB = String(b?.roomNumber || "").trim();
  const roomNumericA = Number(roomA);
  const roomNumericB = Number(roomB);
  const roomAIsNumeric = Number.isFinite(roomNumericA) && roomA !== "";
  const roomBIsNumeric = Number.isFinite(roomNumericB) && roomB !== "";
  if (roomAIsNumeric && roomBIsNumeric && roomNumericA !== roomNumericB) {
    return roomNumericA - roomNumericB;
  }

  return roomA.localeCompare(roomB, "uz", {
    numeric: true,
    sensitivity: "base",
  });
};

const groupDailyGuestRows = (rows, { byOrganization = false, ordinaryOnly = false } = {}) => {
  const sourceRows = byOrganization
    ? rows.filter((guest) => String(guest.organization || "").trim())
      .map((guest) => ({ ...guest, organization: String(guest.organization).trim() }))
    : ordinaryOnly
      ? rows.filter((guest) => !String(guest.organization || "").trim())
      : rows;
  return Array.from(
    sourceRows.reduce((rooms, guest) => {
      const roomKey = String(guest.roomId || guest.roomNumber || "");
      const key = byOrganization ? JSON.stringify([roomKey, guest.organization]) : roomKey;
      const current = rooms.get(key);
      if (!current) {
        rooms.set(key, { ...guest, fullName: [guest.fullName], note: [String(guest.note || "").trim()] });
        return rooms;
      }
      current.fullName.push(guest.fullName);
      current.note.push(String(guest.note || "").trim());
      current.guestCount += guest.guestCount;
      current.openingPrepayment += guest.openingPrepayment;
      current.openingDebt += guest.openingDebt;
      current.cash += guest.cash;
      current.card += guest.card;
      current.transfer += guest.transfer;
      current.closingPrepayment += guest.closingPrepayment;
      current.closingDebt += guest.closingDebt;
      current.dailyRate += guest.dailyRate;
      current.organization = current.organization || guest.organization;
      return rooms;
    }, new Map()).values(),
  ).map((guest) => ({
    ...guest,
    note: guest.note.map((note, index) =>
      note && guest.guestCount > 1
        ? `${guest.fullName[index] || "Mehmon"}: ${note}`
        : note,
    ).filter(Boolean).join("\n"),
    fullName: guest.fullName.filter(Boolean).join("\n"),
  })).sort(compareRoomRows);
};

const splitBalance = (balance) => ({
  prepayment: Math.max(0, balance),
  debt: Math.max(0, -balance),
});

const getOperationalDay = (date) => {
  const localDate = moment(date).tz(TIMEZONE);
  if (localDate.hour() < 12) localDate.subtract(1, "day");
  return localDate.startOf("day");
};

const calculateDailyGuestBalance = ({ guest, reportDay, dayStart, nextDayStart }) => {
  const checkInOperationalDay = getOperationalDay(guest.checkInAt || dayStart);
  const previousBillableDays = Math.max(
    0,
    reportDay.clone().startOf("day").diff(checkInOperationalDay, "day"),
  );
  const payments = (guest.payments || []).reduce(
    (totals, payment) => {
      const createdAt = new Date(payment.createdAt);
      const amount = Number(payment.amount || 0);
      if (Number.isNaN(createdAt.getTime()) || createdAt >= nextDayStart) return totals;

      if (createdAt < dayStart) {
        totals.beforeDay += amount;
        return totals;
      }

      const type = String(payment.type || "").toLowerCase();
      if (type === "naqd" || type === "cash") totals.cash += amount;
      else if (type === "karta" || type === "card" || type === "click") totals.card += amount;
      else if (type === "bank" || type === "transfer") totals.transfer += amount;
      return totals;
    },
    { beforeDay: 0, cash: 0, card: 0, transfer: 0 },
  );

  const currentDayRate = getDailyRateForDay(
    guest,
    previousBillableDays + 1,
  );
  const previousLodgingAmount = previousBillableDays
    ? getLodgingTotal(guest, previousBillableDays)
    : 0;
  const opening = splitBalance(payments.beforeDay - previousLodgingAmount);
  const todayPayments = payments.cash + payments.card + payments.transfer;
  const closing = splitBalance(
    opening.prepayment - opening.debt + todayPayments - currentDayRate,
  );

  return { opening, closing, payments };
};

const getDailyActiveGuestFilter = ({ dayStart, snapshotAt }) => ({
  checkInAt: { $lte: snapshotAt },
  $or: [
    { status: "active" },
    { status: "checked_out", checkOutAt: { $gt: dayStart } },
  ],
});

const getReportsSummary = async (req, res) => {
  try {
    const base = getMonthBase(req.query.month);
    const monthKey = base.format("YYYY-MM");
    const monthStart = base.clone().startOf("month");
    const nextMonthStart = base.clone().add(1, "month").startOf("month");

    const [paymentsAgg = {}, expensesAgg = {}, roomStatusAgg = {}, bookingStats = {}, hallStats = {}, servicesAgg = {}, guestStats = {}, blacklistedCount, vipPendingCount, loyalGuestsCount, activeEmployees, activeServices] =
      await Promise.all([
        Guest.aggregate([
          { $unwind: "$payments" },
          {
            $match: {
              "payments.createdAt": {
                $gte: monthStart.toDate(),
                $lt: nextMonthStart.toDate(),
              },
            },
          },
          {
            $lookup: {
              from: "rooms",
              localField: "room",
              foreignField: "_id",
              as: "roomDoc",
            },
          },
          {
            $unwind: {
              path: "$roomDoc",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $facet: {
              totals: [
                {
                  $group: {
                    _id: null,
                    count: { $sum: 1 },
                    totalAmount: { $sum: { $ifNull: ["$payments.amount", 0] } },
                  },
                },
              ],
              byRoom: [
                {
                  $group: {
                    _id: "$roomDoc.roomNumber",
                    totalAmount: { $sum: { $ifNull: ["$payments.amount", 0] } },
                  },
                },
                { $sort: { totalAmount: -1 } },
              ],
              byCategory: [
                {
                  $group: {
                    _id: "$roomDoc.category",
                    totalAmount: { $sum: { $ifNull: ["$payments.amount", 0] } },
                  },
                },
                { $sort: { totalAmount: -1 } },
              ],
            },
          },
        ]).then((result) => result?.[0] || {}),
        Expense.aggregate([
          {
            $match: {
              spentAt: {
                $gte: monthStart.toDate(),
                $lt: nextMonthStart.toDate(),
              },
            },
          },
          {
            $facet: {
              totals: [
                {
                  $group: {
                    _id: null,
                    totalAmount: { $sum: { $ifNull: ["$amount", 0] } },
                    categoriesCount: { $addToSet: "$category" },
                  },
                },
              ],
            },
          },
        ]).then((result) => result?.[0] || {}),
        Room.aggregate([
          {
            $group: {
              _id: "$status",
              count: { $sum: 1 },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: "$count" },
              byStatus: {
                $push: {
                  k: "$_id",
                  v: "$count",
                },
              },
            },
          },
          {
            $project: {
              _id: 0,
              total: 1,
              byStatus: { $arrayToObject: "$byStatus" },
            },
          },
        ]).then((result) => result?.[0] || {}),
        Guest.aggregate([
          {
            $facet: {
              booked: [
                {
                  $match: {
                    status: "booked",
                    bookedForAt: {
                      $gte: monthStart.toDate(),
                      $lt: nextMonthStart.toDate(),
                    },
                  },
                },
                { $count: "count" },
              ],
              overdue: [
                {
                  $match: {
                    status: "active",
                    checkoutDueAt: { $lt: new Date() },
                  },
                },
                {
                  $group: {
                    _id: null,
                    count: { $sum: 1 },
                    totalDebt: { $sum: { $ifNull: ["$debtAmount", 0] } },
                  },
                },
              ],
            },
          },
        ]).then((result) => result?.[0] || {}),
        HallBooking.aggregate([
          {
            $match: {
              createdAt: {
                $gte: monthStart.toDate(),
                $lt: nextMonthStart.toDate(),
              },
            },
          },
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              totalAmount: { $sum: { $ifNull: ["$totalAmount", 0] } },
              totalDebt: { $sum: { $ifNull: ["$debtAmount", 0] } },
            },
          },
        ]).then((result) => result?.[0] || {}),
        Guest.aggregate([
          { $unwind: "$services" },
          {
            $match: {
              "services.usedAt": {
                $gte: monthStart.toDate(),
                $lt: nextMonthStart.toDate(),
              },
            },
          },
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              totalAmount: { $sum: { $ifNull: ["$services.totalAmount", 0] } },
            },
          },
        ]).then((result) => result?.[0] || {}),
        Guest.aggregate([
          {
            $facet: {
              arrived: [
                {
                  $match: {
                    checkInAt: {
                      $gte: monthStart.toDate(),
                      $lt: nextMonthStart.toDate(),
                    },
                  },
                },
                { $count: "count" },
              ],
              left: [
                {
                  $match: {
                    checkOutAt: {
                      $gte: monthStart.toDate(),
                      $lt: nextMonthStart.toDate(),
                    },
                  },
                },
                { $count: "count" },
              ],
              debtors: [
                { $match: { debtAmount: { $gt: 0 } } },
                {
                  $group: {
                    _id: null,
                    count: { $sum: 1 },
                    totalDebt: { $sum: { $ifNull: ["$debtAmount", 0] } },
                    over7Days: {
                      $sum: {
                        $cond: [
                          {
                            $lt: [
                              "$checkInAt",
                              moment().tz(TIMEZONE).subtract(7, "days").toDate(),
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    },
                  },
                },
              ],
              vip: [
                { $match: { vip: true } },
                { $count: "count" },
              ],
            },
          },
        ]).then((result) => result?.[0] || {}),
        Guest.countDocuments({ isBlacklisted: true }),
        VipRequest.countDocuments({ status: "pending" }),
        Guest.aggregate([
          {
            $group: {
              _id: "$passport",
              visits: { $sum: 1 },
            },
          },
          {
            $match: {
              _id: { $nin: [null, ""] },
              visits: { $gt: 1 },
            },
          },
          { $count: "count" },
        ]).then((result) => Number(result?.[0]?.count || 0)),
        Employee.countDocuments({ isActive: true }),
        Service.countDocuments({ isActive: true }),
      ]);

    const paymentTotals = paymentsAgg?.totals?.[0] || {};
    const topRoom = paymentsAgg?.byRoom?.[0] || {};
    const topCategory = paymentsAgg?.byCategory?.[0] || {};
    const expenseTotals = expensesAgg?.totals?.[0] || {};
    const occupiedRooms = Number(roomStatusAgg?.byStatus?.band || 0);
    const totalRooms = Number(roomStatusAgg?.total || 0);
    const occupancyPercent =
      totalRooms > 0
        ? Number(((occupiedRooms / totalRooms) * 100).toFixed(1))
        : 0;
    const bookedCount = Number(bookingStats?.booked?.[0]?.count || 0);
    const overdue = bookingStats?.overdue?.[0] || {};
    const arrivedCount = Number(guestStats?.arrived?.[0]?.count || 0);
    const leftCount = Number(guestStats?.left?.[0]?.count || 0);
    const debtors = guestStats?.debtors?.[0] || {};
    const vipCount = Number(guestStats?.vip?.[0]?.count || 0);

    return response.success(res, "Hisobotlar summary ma'lumotlari", {
      month: monthKey,
      timezone: TIMEZONE,
      generatedAt: new Date().toISOString(),
      sections: {
        finance: {
          paymentRegistry: {
            count: Number(paymentTotals?.count || 0),
            totalAmount: Number(paymentTotals?.totalAmount || 0),
          },
          roomRevenue: {
            activeRoomsCount: Number(paymentsAgg?.byRoom?.length || 0),
            topRoomNumber: topRoom?._id || "-",
            topRoomAmount: Number(topRoom?.totalAmount || 0),
          },
          categoryRevenue: {
            categoriesCount: Number(paymentsAgg?.byCategory?.length || 0),
            topCategory: topCategory?._id || "-",
            topCategoryAmount: Number(topCategory?.totalAmount || 0),
          },
          profitLoss: {
            revenue: Number(paymentTotals?.totalAmount || 0),
            expense: Number(expenseTotals?.totalAmount || 0),
            net:
              Number(paymentTotals?.totalAmount || 0) -
              Number(expenseTotals?.totalAmount || 0),
          },
          expenseBreakdown: {
            totalAmount: Number(expenseTotals?.totalAmount || 0),
            categoriesCount: Number(expenseTotals?.categoriesCount?.length || 0),
          },
        },
        operations: {
          occupancyHistory: {
            occupancyPercent,
            occupiedRooms,
            totalRooms,
          },
          bookings: {
            count: bookedCount,
          },
          checkoutDelays: {
            count: Number(overdue?.count || 0),
            totalDebt: Number(overdue?.totalDebt || 0),
          },
          hallBookings: {
            count: Number(hallStats?.count || 0),
            totalAmount: Number(hallStats?.totalAmount || 0),
            totalDebt: Number(hallStats?.totalDebt || 0),
          },
        },
        guests: {
          guestFlow: {
            arrived: arrivedCount,
            left: leftCount,
          },
          debtAging: {
            count: Number(debtors?.count || 0),
            totalDebt: Number(debtors?.totalDebt || 0),
            over7Days: Number(debtors?.over7Days || 0),
          },
          vipGuests: {
            count: vipCount,
            pendingRequests: Number(vipPendingCount || 0),
          },
          blacklist: {
            count: Number(blacklistedCount || 0),
          },
          loyalGuests: {
            repeatGuests: Number(loyalGuestsCount || 0),
          },
        },
        extra: {
          servicesRevenue: {
            count: Number(servicesAgg?.count || 0),
            totalAmount: Number(servicesAgg?.totalAmount || 0),
            activeServices: Number(activeServices || 0),
          },
          employeeActivity: {
            activeEmployees: Number(activeEmployees || 0),
          },
        },
      },
    });
  } catch (error) {
    return response.serverError(res, error.message);
  }
};

const getClientSalesReport = async (req, res) => {
  try {
    const range = getReportRange({
      from: req.query.from,
      to: req.query.to,
      month: req.query.month,
    });
    if (!range) {
      return response.error(res, "Sana oralig'i noto'g'ri kiritilgan");
    }

    const requestedType = normalizePaymentType(req.query.type);
    const search = String(req.query.query || "").trim();
    const requestedClientType = String(req.query.clientType || "").toLowerCase().trim();
    const requestedFloor = Number(req.query.floor || 0);
    const page = Math.max(Number(req.query.page || 1), 1);
    const limit = Math.min(Math.max(Number(req.query.limit || 30), 1), 100);
    const allowedTypes = new Set(["naqd", "bank", "karta", "click"]);
    const allowedClientTypes = new Set(["guest", "organization", "group"]);
    const typeFilter = allowedTypes.has(requestedType) ? requestedType : "";
    const clientTypeFilter = allowedClientTypes.has(requestedClientType)
      ? requestedClientType
      : "";
    const match = {
      checkInAt: {
        $gte: range.start.toDate(),
        $lte: range.end.toDate(),
      },
    };
    if (typeFilter) match.mainPaymentType = typeFilter;
    if (search) {
      const searchRegex = { $regex: escapeRegex(search), $options: "i" };
      match.$or = [
        { firstname: searchRegex },
        { lastname: searchRegex },
        {
          $expr: {
            $regexMatch: {
              input: {
                $trim: {
                  input: {
                    $concat: [
                      { $ifNull: ["$firstname", ""] },
                      " ",
                      { $ifNull: ["$lastname", ""] },
                    ],
                  },
                },
              },
              regex: escapeRegex(search),
              options: "i",
            },
          },
        },
        { organization: searchRegex },
        { passport: searchRegex },
        { phone: searchRegex },
      ];
    }

    const salesRows = await Guest.aggregate([
      { $match: match },
      {
        $lookup: {
          from: "rooms",
          localField: "room",
          foreignField: "_id",
          as: "roomDoc",
        },
      },
      { $unwind: { path: "$roomDoc", preserveNullAndEmptyArrays: true } },
      ...(Number.isFinite(requestedFloor) && requestedFloor > 0
        ? [{ $match: { "roomDoc.floor": requestedFloor } }]
        : []),
      {
        $lookup: {
          from: "groupbookings",
          localField: "group",
          foreignField: "_id",
          as: "groupDoc",
        },
      },
      { $unwind: { path: "$groupDoc", preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          clientType: {
            $cond: [
              { $ifNull: ["$group", false] },
              "group",
              {
                $cond: [
                  { $gt: [{ $strLenCP: { $ifNull: ["$organization", ""] } }, 0] },
                  "organization",
                  "guest",
                ],
              },
            ],
          },
        },
      },
      ...(clientTypeFilter ? [{ $match: { clientType: clientTypeFilter } }] : []),
      { $sort: { checkInAt: -1 } },
      {
        $project: {
          _id: 0,
          guestId: "$_id",
          fullName: {
            $trim: {
              input: {
                $concat: [
                  { $ifNull: ["$firstname", ""] },
                  " ",
                  { $ifNull: ["$lastname", ""] },
                ],
              },
            },
          },
          passport: { $ifNull: ["$passport", ""] },
          organization: { $ifNull: ["$organization", ""] },
          clientType: 1,
          groupName: { $ifNull: ["$groupDoc.name", ""] },
          roomNumber: { $ifNull: ["$roomDoc.roomNumber", "-"] },
          korpus: { $ifNull: ["$roomDoc.korpus", ""] },
          floor: { $ifNull: ["$roomDoc.floor", null] },
          amount: { $ifNull: ["$totalAmount", 0] },
          paidAmount: { $ifNull: ["$paidAmount", 0] },
          debtAmount: { $ifNull: ["$debtAmount", 0] },
          type: "$mainPaymentType",
          note: { $ifNull: ["$note", ""] },
          createdAt: "$createdAt",
          checkInAt: "$checkInAt",
          checkOutAt: "$checkOutAt",
        },
      },
    ]);

    const totals = salesRows.reduce(
      (summary, row) => {
        const type = normalizePaymentType(row.type);
        const amount = Number(row.amount || 0);
        const paidAmount = Number(row.paidAmount || 0);
        const debtAmount = Number(row.debtAmount || 0);
        summary.total += amount;
        summary.paidAmount += paidAmount;
        summary.debtAmount += debtAmount;
        summary.count += 1;
        if (Object.prototype.hasOwnProperty.call(summary.byType, type)) {
          summary.byType[type].amount += amount;
          summary.byType[type].paidAmount += paidAmount;
          summary.byType[type].debtAmount += debtAmount;
          summary.byType[type].count += 1;
        }
        return summary;
      },
      {
        total: 0,
        paidAmount: 0,
        debtAmount: 0,
        count: 0,
        byType: {
          naqd: { amount: 0, paidAmount: 0, debtAmount: 0, count: 0 },
          bank: { amount: 0, paidAmount: 0, debtAmount: 0, count: 0 },
          karta: { amount: 0, paidAmount: 0, debtAmount: 0, count: 0 },
          click: { amount: 0, paidAmount: 0, debtAmount: 0, count: 0 },
        },
      },
    );

    return response.success(res, "Mijozlar savdo hisoboti", {
      range: {
        from: range.start.format("YYYY-MM-DD"),
        to: range.end.format("YYYY-MM-DD"),
        label: range.label,
      },
      type: typeFilter || "all",
      clientType: clientTypeFilter || "all",
      totals,
      items: salesRows.slice((page - 1) * limit, page * limit).map((row) => ({
        ...row,
        amount: Number(row.amount || 0),
        paidAmount: Number(row.paidAmount || 0),
        debtAmount: Number(row.debtAmount || 0),
      })),
      pagination: {
        page,
        limit,
        total: salesRows.length,
        totalPages: Math.max(Math.ceil(salesRows.length / limit), 1),
      },
    });
  } catch (error) {
    return response.serverError(res, error.message);
  }
};

const getDailyReport = async (req, res) => {
  try {
    const day = getReportDay(req.query.date);
    const includeAllRooms = String(req.query.includeAllRooms || "") === "true";
    const roomFilters = {};
    const korpus = String(req.query.korpus || "").trim().toUpperCase();
    const floor = Number(req.query.floor || 0);
    if (includeAllRooms && korpus) roomFilters.korpus = korpus;
    if (includeAllRooms && Number.isFinite(floor) && floor > 0) {
      roomFilters.floor = floor;
    }
    if (!day) {
      return response.error(res, "Sana YYYY-MM-DD formatida bo'lishi kerak");
    }

    const today = moment.tz(TIMEZONE).startOf("day");
    if (day.isAfter(today, "day")) {
      return response.error(res, "Kelajak sanasi uchun hisobot olib bo'lmaydi");
    }

    // Hotel daily reports follow the operational day: 12:00 to 12:00.
    const dayStart = day.clone().hour(12).minute(0).second(0).millisecond(0).toDate();
    const nextDayStart = day.clone().add(1, "day").hour(12).minute(0).second(0).millisecond(0).toDate();
    const snapshotAt = new Date(Math.min(Date.now(), nextDayStart.getTime() - 1));

    const [guestPaymentRows, hallPaymentRows, expenses, servicesAgg, activeGuests, rooms] =
      await Promise.all([
        Guest.aggregate([
          { $unwind: "$payments" },
          { $match: { "payments.createdAt": { $gte: dayStart, $lt: nextDayStart } } },
          { $sort: { "payments.createdAt": 1 } },
          { $project: {
            _id: 0,
            guestId: { $toString: "$_id" },
            room: "$room",
            roomStays: "$roomStays",
            checkInAt: "$checkInAt",
            firstname: "$firstname",
            lastname: "$lastname",
            amount: { $ifNull: ["$payments.amount", 0] },
            type: "$payments.type",
            createdAt: "$payments.createdAt",
          } },
        ]),
        HallBooking.aggregate([
          { $unwind: "$payments" },
          { $match: { "payments.createdAt": { $gte: dayStart, $lt: nextDayStart } } },
          { $sort: { "payments.createdAt": 1 } },
          { $project: {
            _id: 0,
            amount: { $ifNull: ["$payments.amount", 0] },
            type: "$payments.type",
            createdAt: "$payments.createdAt",
            source: { $concat: [{ $ifNull: ["$hallName", "Zal"] }, " - ", { $ifNull: ["$eventName", ""] }] },
          } },
        ]),
        Expense.find({ spentAt: { $gte: dayStart, $lt: nextDayStart } })
          .select("title category amount paymentType spentAt")
          .sort({ spentAt: 1 })
          .lean(),
        Guest.aggregate([
          { $unwind: "$services" },
          { $match: { "services.usedAt": { $gte: dayStart, $lt: nextDayStart } } },
          { $group: { _id: null, totalAmount: { $sum: { $ifNull: ["$services.totalAmount", 0] } } } },
        ]).then((rows) => rows?.[0] || {}),
        Guest.find(getDailyActiveGuestFilter({ dayStart, snapshotAt }))
          .populate("room", "roomNumber floor korpus capacity activeGuestsCount category prices status")
          .populate("roomStays.room", "roomNumber floor korpus capacity category prices")
          .select(
            "firstname lastname organization note room roomStays stayDays billableDays dailyRate dailyRates totalAmount paidAmount debtAmount payments status vip checkInAt checkOutAt checkoutDueAt",
          )
          .sort({ "room.roomNumber": 1, createdAt: 1 })
          .lean(),
        Room.find({ createdAt: { $lt: nextDayStart }, ...roomFilters })
          .select("_id roomNumber floor korpus capacity category prices status")
          .sort({ roomNumber: 1 })
          .lean(),
      ]);

    const historicalRoomIds = [...new Set([...activeGuests, ...guestPaymentRows]
      .flatMap((guest) => [guest.room, ...(guest.roomStays || []).map((stay) => stay.room)])
      .map((room) => String(room?._id || room))
      .filter((id) => /^[0-9a-fA-F]{24}$/.test(id)))];
    const historicalRooms = historicalRoomIds.length
      ? await Room.find({ _id: { $in: historicalRoomIds } })
        .select("_id roomNumber floor korpus capacity category prices").lean()
      : [];
    const roomById = new Map([...rooms, ...historicalRooms]
      .map((room) => [String(room._id), room]));

    guestPaymentRows.forEach((row) => {
      const roomAtPayment = getRoomAt(row, row.createdAt);
      const paymentRoom = roomById.get(String(roomAtPayment?._id || roomAtPayment));
      row.source = `Xona ${paymentRoom?.roomNumber || "-"} - ${row.firstname || ""} ${row.lastname || ""}`.trim();
    });

    const payments = [...guestPaymentRows, ...hallPaymentRows]
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    const paymentTotals = payments.reduce(
      (totals, payment) => {
        const amount = Number(payment.amount || 0);
        totals.total += amount;
        totals[payment.type] = Number(totals[payment.type] || 0) + amount;
        return totals;
      },
      { total: 0, naqd: 0, karta: 0, click: 0, bank: 0 },
    );
    const expenseTotal = expenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const activeGuestRows = activeGuests.map((guest) => {
      const roomAtDate = getRoomAt(guest, snapshotAt);
      const roomDoc = roomById.get(String(roomAtDate?._id || roomAtDate)) || roomAtDate || {};
      const fullName = `${guest.firstname || ""} ${guest.lastname || ""}`.trim();
      const baseDailyRate = Number(guest.dailyRate || roomDoc.prices?.oddiy || 0);
      const checkInOperationalDay = getOperationalDay(guest.checkInAt || dayStart);
      const dayNumber = Math.max(
        1,
        day.clone().startOf("day").diff(checkInOperationalDay, "day") + 1,
      );
      const dailyRate = guest.vip
        ? 0
        : getDailyRateForDay({ ...guest, dailyRate: baseDailyRate }, dayNumber);
      const balance = calculateDailyGuestBalance({
        guest,
        reportDay: day,
        dayStart,
        nextDayStart,
      });
      return {
        roomId: roomDoc._id,
        roomNumber: roomDoc.roomNumber || "-",
        floor: roomDoc.floor || "-",
        korpus: roomDoc.korpus || "-",
        organization: String(guest.organization || "").trim(),
        note: String(guest.note || "").trim(),
        guestCount: 1,
        dailyRate,
        breakfast: 0,
        openingPrepayment: balance.opening.prepayment,
        openingDebt: balance.opening.debt,
        cash: balance.payments.cash,
        card: balance.payments.card,
        transfer: balance.payments.transfer,
        fullName,
        closingPrepayment: balance.closing.prepayment,
        closingDebt: balance.closing.debt,
      };
    });
    const occupiedGuestRows = groupDailyGuestRows(activeGuestRows);
    const organizationGuestRows = groupDailyGuestRows(
      activeGuestRows,
      { byOrganization: true },
    ).filter((guest) =>
      (!roomFilters.korpus || guest.korpus === roomFilters.korpus) &&
      (!roomFilters.floor || Number(guest.floor) === Number(roomFilters.floor)),
    );
    const ordinaryGuestRows = groupDailyGuestRows(
      activeGuestRows,
      { ordinaryOnly: true },
    ).filter((guest) =>
      (!roomFilters.korpus || guest.korpus === roomFilters.korpus) &&
      (!roomFilters.floor || Number(guest.floor) === Number(roomFilters.floor)),
    );
    const filteredOccupiedGuestRows = includeAllRooms
      ? occupiedGuestRows.filter((guest) => {
          const matchesKorpus = !roomFilters.korpus || guest.korpus === roomFilters.korpus;
          const matchesFloor = !roomFilters.floor || Number(guest.floor) === Number(roomFilters.floor);
          return matchesKorpus && matchesFloor;
        })
      : occupiedGuestRows;
    const groupedGuestRows = includeAllRooms
      ? [
          ...filteredOccupiedGuestRows,
          ...rooms
            .filter(
              (room) =>
                !filteredOccupiedGuestRows.some(
                  (guest) => String(guest.roomId || "") === String(room._id || ""),
                ),
            )
            .map((room) => ({
              roomId: room._id,
              roomNumber: room.roomNumber || "-",
              floor: room.floor || "-",
              korpus: room.korpus || "-",
              organization: "",
              guestCount: 0,
              dailyRate: 0,
              breakfast: 0,
              openingPrepayment: 0,
              openingDebt: 0,
              cash: 0,
              card: 0,
              transfer: 0,
              fullName: "",
              closingPrepayment: 0,
              closingDebt: 0,
            })),
        ].sort(compareRoomRows)
      : filteredOccupiedGuestRows;
    const occupiedRooms = filteredOccupiedGuestRows.length;
    const arrivals = await Guest.countDocuments({ checkInAt: { $gte: dayStart, $lt: nextDayStart } });
    const departures = await Guest.countDocuments({ checkOutAt: { $gte: dayStart, $lt: nextDayStart } });

    return response.success(res, "Kunlik hisobot ma'lumotlari", {
      date: day.format("YYYY-MM-DD"),
      timezone: TIMEZONE,
      generatedAt: new Date().toISOString(),
      revenue: {
        total: paymentTotals.total,
        room: guestPaymentRows.reduce((sum, item) => sum + Number(item.amount || 0), 0),
        services: Number(servicesAgg.totalAmount || 0),
        hall: hallPaymentRows.reduce((sum, item) => sum + Number(item.amount || 0), 0),
      },
      expenses: {
        total: expenseTotal,
        items: expenses.map((item) => ({
          title: item.title,
          category: item.category,
          amount: Number(item.amount || 0),
          paymentType: item.paymentType,
        })),
      },
      balance: paymentTotals.total - expenseTotal,
      paymentTypes: {
        cash: paymentTotals.naqd,
        card: paymentTotals.karta + paymentTotals.click,
        transfer: paymentTotals.bank,
      },
      operations: {
        occupiedRooms,
        availableRooms: Math.max(0, Number(rooms.length || 0) - occupiedRooms),
        arrivals,
        departures,
        guests: activeGuests.length,
      },
      debt: {
        debtors: groupedGuestRows.filter((row) => row.closingDebt > 0).length,
        total: groupedGuestRows.reduce((sum, row) => sum + row.closingDebt, 0),
      },
      guests: groupedGuestRows,
      organizationGuests: organizationGuestRows,
      ordinaryGuests: ordinaryGuestRows,
    });
  } catch (error) {
    return response.serverError(res, error.message);
  }
};

module.exports = {
  groupDailyGuestRows,
  calculateDailyGuestBalance,
  getClientSalesReport,
  getDailyActiveGuestFilter,
  getDailyReport,
  getReportsSummary,
};
