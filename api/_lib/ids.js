/* Short readable IDs. No 0/O/1/I/L so they can be read out over the phone. */
const crypto = require("crypto");
const ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function code(n = 5) { let s = ""; for (let i = 0; i < n; i++) s += ABC[crypto.randomInt(ABC.length)]; return s; }
const jobId = () => "WR-" + code();
const tradieId = () => "WR-T-" + code();
module.exports = { jobId, tradieId, code };
