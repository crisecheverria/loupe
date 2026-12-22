import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSource } from '../src/analyze.js';
import { reviewSource } from '../src/review.js';

// The same function in each language: an if with three conditions, a loop holding an if,
// else if, else, and a switch with two cases and a fallback.
const SAMPLES = {
  rs: `impl T {
    // comment
    fn work(&self, a: i32, b: i32) -> i32 {
        if a > 1 && b > 2 && a < 9 {
            for x in 0..3 { if x == 1 { g(); } }
        } else if a == 0 { h(); } else { i(); }
        match a { 1 => 2, 2 => 4, _ => 0 }
    }
}`,
  py: `class T:
    # comment
    def work(self, a, b=2):
        if a > 1 and b > 2 and a < 9:
            for x in range(3):
                if x == 1: g()
        elif a == 0: h()
        else: i()
        match a:
            case 1: return 2
            case 2: return 4
            case _: return 0
`,
  go: `package p
// comment
func (t *T) work(a, b int) int {
	if a > 1 && b > 2 && a < 9 {
		for x := 0; x < 3; x++ { if x == 1 { g() } }
	} else if a == 0 { h() } else { i() }
	switch a { case 1: return 2
	case 2: return 4
	default: return 0 }
}`,
  java: `class T {
  // comment
  int work(int a, final int b) {
    if (a > 1 && b > 2 && a < 9) {
      for (int x = 0; x < 3; x++) { if (x == 1) { g(); } }
    } else if (a == 0) { h(); } else { i(); }
    switch (a) { case 1: return 2; case 2: return 4; default: return 0; }
  }
}`,
};

Object.entries(SAMPLES).forEach(([ext, source]) =>
  test(`measures ${ext} like any other language`, async () => {
    const { functions } = await analyzeSource(source, `/nowhere/a.${ext}`);
    const [{ name, line, params, complexity, cognitive, maxDepth, bumps, conditionals }] = functions;
    assert.equal(functions.length, 1);
    assert.deepEqual({ name, line, params, complexity, cognitive, maxDepth, bumps }, { name: 'work', line: 3, params: 2, complexity: 9, cognitive: 10, maxDepth: 3, bumps: 1 });
    assert.deepEqual(conditionals, [{ line: 4, operators: 2 }]);
  }),
);

test('measures Lua, which has no switch, and names functions assigned to a field', async () => {
  const source = `local M = {}
-- comment
M.work = function(a, b)
  local c = b or 2
  if a > 1 and c > 2 and a < 9 then
    for x = 1, 3 do if x == 1 then g() end end
  elseif a == 0 then h() else i() end
end
function M.other() return 1 end
return M`;
  const { functions } = await analyzeSource(source, '/nowhere/a.lua');
  const [{ name, params, complexity, cognitive, maxDepth }, other] = functions;
  assert.deepEqual({ name, params, complexity, cognitive, maxDepth }, { name: 'M.work', params: 2, complexity: 7, cognitive: 9, maxDepth: 3 });
  assert.equal(other.name, 'M.other');
});

test('closures count towards the function around them', async () => {
  const { functions } = await analyzeSource('fn outer() { run(|x| if x { a() }); fn inner() { if y { b() } } }', '/nowhere/a.rs');
  assert.deepEqual(functions.map((f) => [f.name, f.complexity]), [['outer', 3]]);
});

test('findings and duplication work as in JavaScript', async () => {
  const ifs = Array.from({ length: 12 }, (_, i) => `    if value == ${i} { total += ${i}; }`).join('\n');
  const complex = await reviewSource(`fn big(value: i32) {\n${ifs}\n}\n`, '/nowhere/a.rs');
  assert.deepEqual(complex.review.map((f) => [f.category, f.function, f.line]), [['Complex Method', 'big', 1]]);
  const block = (name) => `def ${name}(items):\n    chosen = [i for i in items if i.active and i.price > 10]\n    rows = [(i.id, i.name.upper(), i.price * i.count + i.fee) for i in chosen]\n    rows.sort(key=lambda row: row[2])\n    return rows[0:10], len(rows), sum(row[2] for row in rows)\n`;
  const copied = await reviewSource(block('first') + block('second'), '/nowhere/a.py');
  assert.ok(copied.review.some((f) => f.category === 'Code Duplication'));
});
