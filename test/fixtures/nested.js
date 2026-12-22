export function nested(rows, a, b, c, d) {
  for (const row of rows) {
    if (row.open) {
      while (row.next()) {
        if (row.ready) a(row);
      }
    }
  }
  for (const row of rows) {
    if (row.closed && row.old && !row.kept) {
      b(row);
    }
  }
  return c ?? d;
}
