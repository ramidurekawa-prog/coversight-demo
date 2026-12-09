// Days typed on the Data page for one room on its own data, shaped to test the Scoreboard tabs: `weeks` weeks of
// sales, guests, labor and food cost, ending Sunday Dec 6 2026, steady (with a small weekly wobble, so a usual range
// exists), and labor cost jumping to `jump` of sales over the last `jumpWeeks` weeks (an ongoing change in the wrong
// direction for Over time). Every figure is from this function: nothing typed in a test.
export function scoreboardDays({ weeks = 20, jumpWeeks = 3, jump = 0.4, food = 0.3, labour = 0.28 } = {}) {
  const end = Date.parse('2026-12-06T00:00:00Z');
  const rows = [];
  for (let i = weeks * 7 - 1; i >= 0; i--) {
    const iso = new Date(end - i * 864e5).toISOString().slice(0, 10);
    const wk = Math.floor(i / 7);
    const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
    const sales = [1800, 900, 950, 1000, 1100, 1600, 1900][dow] + (wk % 3) * 40;
    const lab = wk < jumpWeeks ? jump : labour + ((wk % 4) - 1.5) * 0.004;
    rows.push({ date: iso, sales, covers: Math.round(sales / 28), labor_cost: Math.round(sales * lab), food_cost: Math.round(sales * (food + ((wk % 3) - 1) * 0.003)) });
  }
  return rows;
}
