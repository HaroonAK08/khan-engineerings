/**
 * Corrections to the closed year. A correction is a normal production run or
 * claim (so scrap/daig, party khata and profit all move), except that its
 * finished pieces never enter stock: the new year starts from its own count.
 */
const PREVIOUS_YEAR = 2026;

function assertPreviousYearDate(date) {
  if (new Date(date).getUTCFullYear() <= PREVIOUS_YEAR) return;
  const err = new Error(`A ${PREVIOUS_YEAR} correction must be dated in ${PREVIOUS_YEAR}`);
  err.statusCode = 400;
  throw err;
}

module.exports = { PREVIOUS_YEAR, assertPreviousYearDate };
