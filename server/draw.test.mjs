import test from 'node:test';
import assert from 'node:assert/strict';
import { drawAssignments } from './draw.mjs';

function valid(ids, exclusions, pairs) {
  assert.equal(pairs.length, ids.length);
  assert.deepEqual(pairs.map(pair => pair.giver).sort(), [...ids].sort());
  assert.deepEqual(pairs.map(pair => pair.recipient).sort(), [...ids].sort());
  const byGiver = new Map(pairs.map(({ giver,recipient }) => [giver,recipient]));
  for (const { giver,recipient } of pairs) {
    assert.notEqual(giver,recipient);
    assert.notEqual(byGiver.get(recipient),giver);
    assert.ok(!exclusions.some(({ a,b }) => (a===giver && b===recipient) || (b===giver && a===recipient)));
  }
}

function bruteForce(ids, exclusions) {
  const blocked = new Set(exclusions.flatMap(({a,b}) => [a+':'+b,b+':'+a]));
  function recurse(chosen, remaining) {
    const giver=ids[chosen.length];
    if (!remaining.length) return true;
    return remaining.some(recipient => recipient!==giver && !blocked.has(giver+':'+recipient) &&
      chosen[ids.indexOf(recipient)]!==giver && recurse([...chosen,recipient],remaining.filter(other => other!==recipient)));
  }
  return recurse([],ids);
}

test('produces private gifts in disjoint three-person clusters', () => {
  const ids = [1,2,3,4,5,6];
  const exclusions = ids.slice(0,3).flatMap(a => ids.slice(3).map(b => ({a,b})));
  for (let i=0;i<8;i++) valid(ids,exclusions,drawAssignments(ids,exclusions));
});

test('rejects undersized rooms and rooms that can only form reciprocal gifts', () => {
  assert.equal(drawAssignments([1,2]),null);
  assert.equal(drawAssignments([1,2,3,4],[{a:1,b:3},{a:1,b:4},{a:2,b:3},{a:2,b:4}]),null);
});

test('matches brute-force feasibility for every subset of exclusions on four members', () => {
  const ids=[1,2,3,4];
  const all=ids.flatMap(a=>ids.filter(b=>b>a).map(b=>({a,b})));
  for (let mask=0;mask<2**all.length;mask++) {
    const exclusions=all.filter((_,index)=>mask & (1<<index));
    const picks=drawAssignments(ids,exclusions);
    assert.equal(Boolean(picks),bruteForce(ids,exclusions), JSON.stringify(exclusions));
    if (picks) valid(ids,exclusions,picks);
  }
});
