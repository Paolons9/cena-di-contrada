// Pianta della sala: condivisa da server e browser.
(function (root) {
  const BIG = [20, 22, 24, 26, 28, 30];
  const capacity = t => (BIG.includes(t) ? 24 : 16);
  const LEFT = [], RIGHT = [];
  for (let i = 29; i >= 1; i -= 2) LEFT.push(i);
  for (let i = 30; i >= 2; i -= 2) RIGHT.push(i);
  const SEATS = [];
  for (let t = 1; t <= 30; t++) for (let n = 1; n <= capacity(t); n++) SEATS.push(t + "-" + n);
  const SEAT_SET = new Set(SEATS);
  const LAYOUT = { BIG, capacity, LEFT, RIGHT, SEATS, TOTAL: SEATS.length, isSeat: id => SEAT_SET.has(id) };
  if (typeof module !== "undefined" && module.exports) module.exports = LAYOUT;
  else root.LAYOUT = LAYOUT;
})(this);
