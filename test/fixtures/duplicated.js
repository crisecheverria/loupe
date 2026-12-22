export function first(list) {
  return list
    .filter((item) => item.active && item.price > 10)
    .map((item) => ({ id: item.id, label: item.name.toUpperCase(), total: item.price * item.count + item.fee }));
}

export function second(list) {
  return list
    .filter((item) => item.active && item.price > 10)
    .map((item) => ({ id: item.id, label: item.name.toUpperCase(), total: item.price * item.count + item.fee }));
}
