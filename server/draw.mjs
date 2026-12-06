import { randomInt } from 'node:crypto';

function shuffled(items) {
  const values = [...items];
  for (let i = values.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

/** Find a bijection without self-pairs, reciprocal pairs or excluded pairs. */
export function drawAssignments(ids, exclusions = []) {
  if (ids.length < 3 || new Set(ids).size !== ids.length) return null;
  const order = shuffled(ids);
  const forbidden = new Map(ids.map(id => [id, new Set([id])]));
  for (const { a, b } of exclusions) {
    forbidden.get(a)?.add(b);
    forbidden.get(b)?.add(a);
  }
  const graph = new Map(order.map(id => [id, shuffled(order.filter(other => !forbidden.get(id).has(other)))]));
  if ([...graph.values()].some(list => list.length < 2)) return null;

  const pairs = new Map();
  const taken = new Set();

  function solve() {
    if (pairs.size === order.length) return true;
    const available = new Map();
    for (const giver of order) {
      if (pairs.has(giver)) continue;
      const choices = graph.get(giver).filter(receiver => !taken.has(receiver) && pairs.get(receiver) !== giver);
      if (!choices.length) return false;
      available.set(giver, choices);
    }
    const match = new Map();
    function augment(giver, visited) {
      for (const recipient of available.get(giver)) {
        if (visited.has(recipient)) continue;
        visited.add(recipient);
        if (!match.has(recipient) || augment(match.get(recipient), visited)) {
          match.set(recipient, giver);
          return true;
        }
      }
      return false;
    }
    for (const giver of available.keys()) {
      if (!augment(giver, new Set())) return false;
    }
    const [giver, choices] = [...available].reduce((best, candidate) =>
      candidate[1].length < best[1].length ? candidate : best);
    for (const recipient of choices) {
      pairs.set(giver, recipient);
      taken.add(recipient);
      if (solve()) return true;
      pairs.delete(giver);
      taken.delete(recipient);
    }
    return false;
  }

  return solve() ? [...pairs].map(([giver, recipient]) => ({ giver, recipient })) : null;
}
