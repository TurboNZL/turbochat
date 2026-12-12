// Run: node --test test/feedbackPure.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptySession, folderName, notesMarkdown, parseRepo, slug, uploadPlan } from '../web/public/js/feedbackPure.js';

test('names the folder by local date and time', () => assert.equal(folderName(new Date(2026, 11, 8, 9, 5)), '2026-12-08-0905'));
test('makes safe slugs', () => { assert.equal(slug('/chats/Abc 1'), 'chats-abc-1'); assert.equal(slug('/'), 'home'); });
test('writes notes per page and plans the upload', () => {
  const s = emptySession('turbochat');
  s.marks.push({ kind: 'pin', page: '/chat', note: 'Cover is cut off', element: 'img.photo' }, { kind: 'pen', page: '/chat', points: [[1, 2]] });
  s.pages.push({ page: '/chat', png: 'data:image/png;base64,AAAA' });
  assert.match(notesMarkdown(s), /1\. Cover is cut off \(on img\.photo\)/);
  const files = uploadPlan(s, new Date(2026, 11, 8, 9, 5));
  assert.deepEqual(files.map((f) => f.path), ['turbochat/2026-12-08-0905/notes.md', 'turbochat/2026-12-08-0905/annotations.json', 'turbochat/2026-12-08-0905/chat.png']);
  assert.deepEqual({ base64: files[2].base64, content: files[2].content }, { base64: true, content: 'AAAA' });
});
test('reads owner/repo or a github url', () => { assert.deepEqual(parseRepo('https://github.com/octo/feedback.git'), { owner: 'octo', repo: 'feedback' }); assert.equal(parseRepo('nope'), null); });
