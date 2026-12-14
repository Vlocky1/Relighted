import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSse } from '../src/main/link.js';
import { parseJsonAnswer, shaderPrompt, patchPrompt } from '../src/shared/ai-prompts.js';
import { OPS, fragmentFor } from '../src/shared/ops.js';

test('SSE frames are cut at blank lines, the rest kept', () => {
  const [m, rest] = parseSse('data: {"a":1}\n\ndata: {"b"');
  assert.deepEqual(m, ['{"a":1}']);
  assert.equal(rest, 'data: {"b"');
});

test('AI answers: JSON with or without fences', () => {
  assert.deepEqual(parseJsonAnswer('```json\n{"x":1}\n```'), { x: 1 });
  assert.deepEqual(parseJsonAnswer('Sure! {"x":2} hope it helps'), { x: 2 });
  assert.throws(() => parseJsonAnswer('nope'));
});

test('prompts carry the contract and the catalogue', () => {
  assert.match(shaderPrompt('rings'), /vec4 fx\(vec2 uv\)/);
  assert.match(patchPrompt('x'), /feedback \(1 in\)/);
});

test('every operator gives a full shader with its uniforms', () => {
  for (const [id, d] of Object.entries(OPS)) {
    if (d.kind === 'signal') continue; // numbers, no shader
    const src = fragmentFor(d, d.custom ? d.template : null);
    assert.match(src, /^#version 300 es/, id);
    assert.match(src, /vec4 fx\(vec2 uv\)/, id);
    for (const p of d.params) if (p.type !== 'text') assert.ok(src.includes(`p_${p.id};`), `${id}.${p.id}`);
  }
});
