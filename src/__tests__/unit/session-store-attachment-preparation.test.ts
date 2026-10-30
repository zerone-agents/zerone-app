import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession, getMessages, closeDb, getDb } from '../../lib/db';
import { processFileAttachments, resolveStreamFiles } from '../../app/api/chat/_file-attachments';
import { buildFinalPrompt } from '../../lib/agent-client/build-prompt';
import { parseMessageFiles } from '../../components/chat/message-parsers';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';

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
