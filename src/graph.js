const reachableOrder = (start, next, seen) => {
  const order = [];
  const stack = [[start, false]];
  while (stack.length > 0) {
    const [node, done] = stack.pop();
    if (done) order.push(node);
    if (done || seen.has(node)) continue;
    seen.add(node);
    stack.push([node, true], ...next(node).map((other) => [other, false]));
  }
  return order;
};

const reverse = (graph) => {
  const reversed = new Map();
  graph.forEach((targets, from) => targets.forEach((to) => reversed.set(to, [...(reversed.get(to) ?? []), from])));
  return reversed;
};

// Groups of nodes that can all reach each other (Kosaraju), largest first.
export const cycleGroups = (graph) => {
  const seen = new Set();
  const order = [...graph.keys()].flatMap((node) => reachableOrder(node, (n) => graph.get(n) ?? [], seen));
  const reversed = reverse(graph);
  const assigned = new Set();
  return order
    .reverse()
    .map((node) => reachableOrder(node, (n) => reversed.get(n) ?? [], assigned))
    .filter((group) => group.length > 1 || graph.get(group[0])?.includes(group[0]))
    .sort((a, b) => b.length - a.length);
};

export const shortestPath = (graph, from, to) => {
  const previous = new Map([[from, null]]);
  const queue = [from];
  for (const node of queue) {
    if (node === to) break;
    (graph.get(node) ?? []).filter((next) => !previous.has(next)).forEach((next) => {
      previous.set(next, node);
      queue.push(next);
    });
  }
  if (!previous.has(to)) return null;
  const path = [];
  for (let node = to; node !== null; node = previous.get(node)) path.unshift(node);
  return path;
};
