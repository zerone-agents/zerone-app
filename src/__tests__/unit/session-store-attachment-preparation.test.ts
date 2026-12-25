import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession, getMessages, closeDb, getDb } from '../../lib/db';
import { processFileAttachments, resolveStreamFiles } from '../../app/api/chat/_file-attachments';
import { buildFinalPrompt } from '../../lib/agent-client/build-prompt';
import { parseMessageFiles } from '../../components/chat/message-parsers';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';

test('input recovery retains displayed text, badge and uploaded references, never previews or prompt notices', () => {
  try {
    const session = createSession('recovery');
    const files = [{ id: 'a', name: 'note.txt', type: 'text/plain', size: 5, data: Buffer.from('hello').toString('base64') }];
    const badge = { type: 'skill', name: 'review' };
    const display = JSON.stringify([badge, { type: 'text', text: `<!--files:${JSON.stringify(files)}-->原始指令` },
      { type: 'image', source: { data: 'preview' } }]);
    const result = processFileAttachments('notice\n\n---\n\n原始指令', display, files, session);
    assert.deepEqual(JSON.parse(result.savedContent), [badge, { type: 'text', text: `<!--files:${JSON.stringify(result.fileMeta)}-->原始指令` }]);
    assert.doesNotMatch(result.savedContent, /preview|notice|aGVsbG8=/);
    assert.match(result.promptContent, /notice/);
  } finally { closeDb(); }
});

test('a comment delimiter in a filename cannot expose the preview in recovered input', () => {
  try {
    const session = createSession('recovery');
    const files = [{ id: 'a', name: 'a-->b.png', type: 'image/png', size: 5, data: 'aGVsbG8=' }];
    const display = JSON.stringify([{ type: 'text', text: `<!--files:${JSON.stringify(files)}-->看附件` }]);
    const result = processFileAttachments('notice\n看附件', display, files, session);
    assert.doesNotMatch(result.savedContent, /aGVsbG8=|notice/);
    assert.deepEqual(parseMessageFiles(JSON.parse(result.savedContent)[0].text), { files: result.fileMeta, text: '看附件' });
  } finally { closeDb(); }
});

test('a filename containing the array terminator keeps the skill and excludes prompt-only notices on recovery', () => {
  try {
    const session = createSession('recovery');
    const files = [{ id: 'a', name: 'a]-->b.png', type: 'image/png', size: 5, data: 'aGVsbG8=' }];
    const badge = { type: 'skill', name: 'review' };
    const display = JSON.stringify([badge, { type: 'text', text: `<!--files:${JSON.stringify(files)}-->原始指令` }]);
    assert.deepEqual(parseMessageFiles(JSON.parse(display)[1].text), { files, text: '原始指令' });
    const result = processFileAttachments('notice\n\n---\n\n原始指令', display, files, session);
    const blocks = JSON.parse(result.savedContent);
    assert.deepEqual(blocks[0], badge);
    assert.deepEqual(parseMessageFiles(blocks[1].text), { files: result.fileMeta, text: '原始指令' });
    assert.doesNotMatch(result.savedContent, /notice|aGVsbG8=/);
  } finally { closeDb(); }
});

test('attachment preparation does not persist a second body and preserves the actual SDK prompt', async () => {
  try {
    getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
    const session = createSession('attachments');
    const files = [{id:'note',name:'note.txt',type:'text/plain',size:5,data:Buffer.from('hello').toString('base64')}];
    const result = processFileAttachments('actual question','display label',files,session);
    assert.equal(getMessages(session.id).messages.length,0);
    assert.match(result.promptContent,/actual question/);
    assert.doesNotMatch(result.promptContent,/display label/);
    assert.match(result.promptContent,/<!--files:/);
    const input = await buildFinalPrompt({prompt:result.promptContent,files:resolveStreamFiles(files,result.fileMeta),useHistory:false,workingDirectory:session.workspace_directory});
    assert.match(JSON.stringify(input),/note.txt/);
    assert.match(JSON.stringify(input),/actual question/);
    assert.equal(typeof input,'string');
    const projected = parseMessageFiles(input as string);
    assert.equal(projected.files[0]?.name,'note.txt');
    assert.equal(projected.text,'actual question');
    assert.doesNotMatch(projected.text,/<!--files:/);
    getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
    await appendAppMessage(session.id,'user',input as string);
    const history = await readAppHistory(getDb(),session.id);
    assert.ok(history);
    assert.deepEqual(parseMessageFiles(history.messages[0].content).files,projected.files);
    assert.equal(parseMessageFiles(history.messages[0].content).text,'actual question');
    assert.equal(history.messages[0].content,input);
    assert.equal(getMessages(session.id).messages.length,0);
  } finally { closeDb(); }
});


test('attachment projection preserves user-authored prefixes and uncorroborated references', () => {
  const files = [{name:'note.txt',type:'text/plain',filePath:'/safe/note.txt'}];
  const marker = `<!--files:${JSON.stringify(files)}-->`;
  for (const prefix of ['User explanation\n', '[User attached file: /different/note.txt (note.txt)]\n\n', 'Please read the attached file(s) above using your Read tool, then respond to the user\'s message:\n\n']) {
    assert.equal(parseMessageFiles(`${prefix}${marker}question`).text, `${prefix}question`);
  }
  assert.equal(parseMessageFiles(`${marker}  exact user whitespace\n`).text, '  exact user whitespace\n');
});

test('image and mixed attachment prefixes project without changing the user question', () => {
  const image = {name:'picture.png',type:'image/png',filePath:'/safe/picture.png'};
  const file = {name:'note.txt',type:'text/plain',filePath:'/safe/note.txt'};
  const imagePrefix = '[Image from working directory: /safe/picture.png (picture.png)]\n\n';
  const filePrefix = "[User attached file: /safe/note.txt (note.txt)]\n\nPlease read the attached file(s) above using your Read tool, then respond to the user's message:\n\n";
  for (const [files,prefix] of [[[image],imagePrefix],[[image,file],imagePrefix+filePrefix],[[image,file],filePrefix]] as const) {
    const content = `${prefix}<!--files:${JSON.stringify(files)}-->my question`;
    assert.equal(parseMessageFiles(content).text,'my question');
    assert.deepEqual(parseMessageFiles(content).files,files);
  }
});

test('local input recovery stores only the validated skill source and keeps it out of the prompt', () => {
  try {
    const session = createSession('skill recovery');
    const display = JSON.stringify([{ type: 'skill', name: 'wrong', skillSourceId: 'spoofed' }, { type: 'text', text: 'question' }]);
    const selection = { skillName: 'summary', skillSourceId: 'selected-source' };
    const result = processFileAttachments('question', display, undefined, session, selection);
    assert.deepEqual(JSON.parse(result.savedContent)[0], { type: 'skill', name: 'summary', skillSourceId: 'selected-source' });
    assert.equal(result.promptContent, 'question');
  } finally { closeDb(); }
});
