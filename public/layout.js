// Pianta della sala: condivisa da server e browser.
(function (root) {
  // 21 dic 2026: 30 tavoli, 568 posti. Dispari a sinistra, pari a destra, numeri crescenti verso il palco.
  // Grandi da 26 (13 per lato), "lunghi" da 18 (9 per lato), gli altri da 16.
  const BIG = [18, 20, 22, 24, 26, 28, 30];
  const TABLES = 30;
  const ORTO_AFTER = 22; // l'orto sta dopo questo tavolo, sul lato destro
  const LONG = [11, 13, 15, 16, 17, 19, 21, 23, 25];
  const capacity = t => (BIG.includes(t) ? 26 : LONG.includes(t) ? 18 : 16);
  const LEFT = [], RIGHT = [];
  for (let i = TABLES % 2 ? TABLES : TABLES - 1; i >= 1; i -= 2) LEFT.push(i);
  for (let i = TABLES % 2 ? TABLES - 1 : TABLES; i >= 2; i -= 2) RIGHT.push(i);
  const SEATS = [];
  for (let t = 1; t <= TABLES; t++) for (let n = 1; n <= capacity(t); n++) SEATS.push(t + "-" + n);
  const SEAT_SET = new Set(SEATS);
  const LAYOUT = { TABLES, ORTO_AFTER, BIG, LONG, capacity, LEFT, RIGHT, SEATS, TOTAL: SEATS.length, isSeat: id => SEAT_SET.has(id) };
  if (typeof module !== "undefined" && module.exports) module.exports = LAYOUT;
  else root.LAYOUT = LAYOUT;
})(this);
