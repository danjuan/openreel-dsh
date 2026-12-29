import assert from "node:assert/strict";
import test from "node:test";
import { checkCases, commands, compare } from "../scripts/agent-coverage.mjs";
import { controlsIn } from "../editor/apps/web/vite-plugins/agent-controls.mjs";

test("new UI entry, conditional handle and changed handler stop the reviewed build", () => {
  const before = '<button onClick={trim}>Trim</button>';
  const after = '<><button onClick={crop}>Trim</button>{selected && <div onPointerDown={move} />}<button onClick={add}>Add</button></>';
  const entries = text => controlsIn("Clip.tsx",text).rows.map(({ name,code })=>name+"\t"+code);
  const failures = compare(entries(before),entries(after));
  assert.equal(failures.length,3);
  assert.match(failures.join("\n"), /Unregistered: .*onPointerDown/);
  assert.match(failures.join("\n"), /Unregistered: .*onClick/);
  assert.match(failures.join("\n"), /Changed: .*crop/);
  const output = controlsIn("Clip.tsx",after,true).source;
  assert.match(output,/data-or-component="Clip" data-or-events="drag"/);
  assert.match(output,/data-or-events="click"/);
  const section = controlsIn("Tools.tsx",'<InspectorSection sectionId="audio-effects"/>').rows;
  assert.deepEqual(section.map(item => item.target),["workspace.section"]);
});

test("removed Agent handler and narrower parameter range both fail", () => {
  const source = 'const ops = { "clip.opacity": edit({opacity:"number 0 1"}, update) }';
  const entries = text => commands("edit.ts",text).map(op=>op.name+"\t"+op.params);
  const expected = entries(source);
  assert.equal(expected.length,1);
  assert.match(compare(expected,entries("const ops = {}"))[0],/Removed: clip.opacity/);
  assert.match(compare(expected,entries(source.replace("0 1","0 0.8")))[0],/Changed: clip.opacity.*0 0.8/);
});

test("missing, renamed or skipped behavior tests cannot pass using a textual reference", () => {
  const check = code => checkCases(["clip.opacity"],"test.ts",code);
  const testCase = 'it("clip.opacity",async()=>{ await run("clip.opacity",{ opacity: 0.5 }); expect(clip.opacity).toBe(0.5); })';
  assert.deepEqual(check(testCase),[]);
  assert.ok(check("").length);
  assert.ok(check(testCase.replace('run("clip.opacity"', 'run("another"')).length);
  assert.ok(check(testCase.replace("it(","it.skip(")).length);
  assert.ok(check('it("clip.opacity",()=>expect(true).toBe(true))').length);
});
