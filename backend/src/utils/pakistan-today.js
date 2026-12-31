/** Today's date in Pakistan, YYYY-MM-DD. The server runs in UTC, five hours behind. */
function pakistanToday() {
  return new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
}

module.exports = { pakistanToday };
