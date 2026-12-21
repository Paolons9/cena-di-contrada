// Pianta della sala: condivisa da server e browser.
(function (root) {
  const NAMES = {1:"Imperato",2:"Montanini",3:"Rocchi",4:"Lauri",5:"Patrizi",6:"Brestoli",7:"Luzi",8:"Allegrini",9:"Fabiola",10:"Elisa Castura'",11:"Vagnarelli",12:"Cisbani",13:"Morroni",14:"Telloni",15:"Genitori Tamburini",16:"Tiro alla fune 2",17:"Sbandieratori 2",18:"Tiro alla fune 1",19:"Sbandieratori 1",20:"Notto",21:"Genitori Sbandieratori + D'Ambrogio",22:"Cioni",23:"Arcieri",24:"Rei",25:"Galantini",26:"Tatu",27:"Tamburini",28:"NDR",29:"Under 21",30:"Corsa"};
  const BIG = [20, 22, 24, 26, 28, 30];
  const capacity = t => (BIG.includes(t) ? 24 : 16);
  const LEFT = [], RIGHT = [];
  for (let i = 29; i >= 1; i -= 2) LEFT.push(i);
  for (let i = 30; i >= 2; i -= 2) RIGHT.push(i);
  const SEATS = [];
  for (let t = 1; t <= 30; t++) for (let n = 1; n <= capacity(t); n++) SEATS.push(t + "-" + n);
  const SEAT_SET = new Set(SEATS);
  const LAYOUT = { NAMES, BIG, capacity, LEFT, RIGHT, SEATS, TOTAL: SEATS.length, isSeat: id => SEAT_SET.has(id) };
  if (typeof module !== "undefined" && module.exports) module.exports = LAYOUT;
  else root.LAYOUT = LAYOUT;
})(this);
