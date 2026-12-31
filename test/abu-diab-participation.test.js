import test from 'node:test';
import assert from 'node:assert/strict';
import { makeContextPrompt } from '../src/guards.js';

const context = {
  ownerText: 'مرحبا يا شباب',
  recentMessages: [],
  memories: [],
  agentMemories: [],
  relevantMessages: []
};

test('Abu Diab is instructed to answer every non-empty owner message', () => {
  const prompt = makeContextPrompt({ ...context, agentId: 'abu-diab' });
  assert.match(prompt, /لا تستخدم \[NO_REPLY\] مع أي رسالة نصية منه/);
  assert.match(prompt, /أجب دائماً بجملة طبيعية قصيرة/);
});

test('other agents retain their independent optional-participation policy', () => {
  const prompt = makeContextPrompt({ ...context, agentId: 'abu-ahmad' });
  assert.match(prompt, /قرار المشاركة: لست مضطراً للرد على كل رسالة/);
});
