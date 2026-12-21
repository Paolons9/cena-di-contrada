// Pianta della sala: condivisa da server e browser.
(function (root) {
  // 21 dic 2026: aggiunti vicino al palco 31 e 33 (sinistra, da 16) e 32 (destra, da 26): 616 posti
  const BIG = [20, 22, 24, 26, 28, 30, 32];
  const TABLES = 33;
  // 21 dic 2026: tavoli grandi da 26 (13 per lato); 15-29 dispari e il 18 da 18 (9 per lato); gli altri da 16
  const LONG = [15, 17, 18, 19, 21, 23, 25, 27, 29];
  const capacity = t => (BIG.includes(t) ? 26 : LONG.includes(t) ? 18 : 16);
  const LEFT = [], RIGHT = [];
  for (let i = TABLES; i >= 1; i -= 2) LEFT.push(i);
  for (let i = TABLES - 1; i >= 2; i -= 2) RIGHT.push(i);
  const SEATS = [];
  for (let t = 1; t <= TABLES; t++) for (let n = 1; n <= capacity(t); n++) SEATS.push(t + "-" + n);
  const SEAT_SET = new Set(SEATS);
  const LAYOUT = { TABLES, BIG, LONG, capacity, LEFT, RIGHT, SEATS, TOTAL: SEATS.length, isSeat: id => SEAT_SET.has(id) };
  if (typeof module !== "undefined" && module.exports) module.exports = LAYOUT;
  else root.LAYOUT = LAYOUT;
})(this);
