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
    assert.match(projected.text,/actual question/);
    assert.doesNotMatch(projected.text,/<!--files:/);
    getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
    await appendAppMessage(session.id,'user',input as string);
    const history = await readAppHistory(getDb(),session.id);
    assert.ok(history);
    assert.deepEqual(parseMessageFiles(history.messages[0].content).files,projected.files);
    assert.equal(getMessages(session.id).messages.length,0);
  } finally { closeDb(); }
});
