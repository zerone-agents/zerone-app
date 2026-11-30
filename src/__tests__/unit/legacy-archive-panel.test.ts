import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { LegacyArchivePanel } from '../../components/chat/LegacyArchivePanel';

test('archive entry stays hidden for new and fully mapped sessions and appears only for actual rows', async t => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let response = {items:[] as object[],total:0,nextOffset:null};
  t.mock.method(globalThis,'fetch',async()=>Response.json(response));
  let root!: ReactTestRenderer;
  await act(async()=>{root=create(createElement(LegacyArchivePanel,{sessionId:'native'}));});
  assert.equal(root.toJSON(),null);
  await act(async()=>{root.update(createElement(LegacyArchivePanel,{sessionId:'mapped'}));});
  assert.equal(root.toJSON(),null);
  response={items:[{id:'old',sources:[],kind:'message',blocks:['old text']}],total:1,nextOffset:null};
  await act(async()=>{root.update(createElement(LegacyArchivePanel,{sessionId:'archive'}));});
  assert.equal(root.root.findAllByType('button').length,1);
  response={items:[],total:0,nextOffset:null};
  await act(async()=>{root.update(createElement(LegacyArchivePanel,{sessionId:'new'}));});
  assert.equal(root.toJSON(),null);
  await act(async()=>root.unmount());
});

test('late archive response cannot expose an entry on another session', async t => {
  const pending: Array<(response:Response)=>void> = [];
  t.mock.method(globalThis,'fetch',()=>new Promise<Response>(resolve=>pending.push(resolve)));
  let root!:ReactTestRenderer;
  await act(async()=>{root=create(createElement(LegacyArchivePanel,{sessionId:'old'}));});
  await act(async()=>{root.update(createElement(LegacyArchivePanel,{sessionId:'new'}));});
  await act(async()=>pending[1](Response.json({items:[],total:0,nextOffset:null})));
  await act(async()=>pending[0](Response.json({items:[{id:'old',sources:[],kind:'message',blocks:['old']}],total:1,nextOffset:null})));
  assert.equal(root.toJSON(),null);
  await act(async()=>root.unmount());
});
