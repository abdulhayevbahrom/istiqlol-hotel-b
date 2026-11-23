// Existing rooms keep their current rates until a website rate is configured.
const getWebsitePrices = (room) => ({
  oddiy: Number(room?.websitePrices?.oddiy ?? room?.prices?.oddiy ?? 0),
  chetEllik: Number(room?.websitePrices?.chetEllik ?? room?.prices?.chetEllik ?? 0),
});

const getWebsiteRate = (room, guestType) =>
  getWebsitePrices(room)[guestType === "chetellik" ? "chetEllik" : "oddiy"];

module.exports = { getWebsitePrices, getWebsiteRate };
