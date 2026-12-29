import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { createElement, createRef, useImperativeHandle } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useSkillsPopover, verifySkillSelection } from '../../hooks/useSkillsPopover';
import type { CliBadge, PopoverItem } from '../../types';
import { DefaultToolServices, SkillRegistry, SkillTool } from '@zerone-agent/agent-sdk';
import { GET as listSkills } from '../../app/api/skills/route';
import { POST as toggle } from '../../app/api/agents/[id]/skills/route';
import { addAgentSkill, getAgentSkills, getCloudSkill, getDb, saveAgentConfigs, upsertCloudSkill } from '../../lib/db';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';
import { FileMemoryProvider } from '../../lib/memory/file-provider';
import { buildBadgeAppend } from '../../lib/message-input-logic';
import { resolveSkills } from '../../lib/skill-resolver';

const root = path.join(os.homedir(), '.zerone', 'skills');

function install(agentId: string, pkg: string, names: string[], legacy = false) {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  for (const name of names) {
    const dir = path.join(root, pkg, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Example\n---\nBody`, { flag: 'wx' });
  }
  if (legacy) {
    getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(pkg);
  } else {
    upsertCloudSkill(pkg, null, 'expert');
  }
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: [pkg] } }]);
  addAgentSkill(agentId, getCloudSkill(pkg)!.settingKey, true);
}

async function setEnabled(id: string, skillName: string, enabled: boolean) {
  const res = await toggle(new NextRequest('http://localhost/api/agents/' + id + '/skills', {
    method: 'POST', body: JSON.stringify({ skillName, enabled }),
  }), { params: Promise.resolve({ id }) });
  assert.equal(res.status, 200);
}

test('legacy disabled declaration wins once, then the package switch controls queries', async () => {
  const agentId = 'upgrade';
  install(agentId, 'cloud', ['local'], true);
  addAgentSkill(agentId, 'local', false);
  const query = async () => (await resolveAgentStreamConfig({
    agentId, sessionId: 'upgrade', prompt: 'continue', workingDirectory: process.env.ZERONE_DATA_DIR,
  }, new FileMemoryProvider(), () => {})).agentOptions.agent?.availableSkills;
  assert.ok(!(await query())?.includes('local'));
  const key = (await resolveSkills({ agentId })).find(row => row.name === 'cloud')!.settingKey;
  assert.notEqual(key, 'cloud');
  assert.equal(getCloudSkill('cloud')!.settingKey, 'cloud');
  assert.equal(getAgentSkills(agentId).find(row => row.skillName === 'local')?.enabled, false);
  await setEnabled(agentId, key, true);
  assert.ok((await query())?.includes('local'));

  // Independently exercise settings-first migration with a legacy package.
  install(agentId, 'settings-first', ['declared-first'], true);
  addAgentSkill(agentId, 'declared-first', false);
  const settings = await resolveSkills({ agentId });
  const item = settings.find(s => s.name === 'settings-first')!;
  assert.equal(item.enabled, false);
  assert.ok(!settings.some(s => s.name === 'declared-first'));
  await setEnabled(agentId, item.settingKey, true);
  assert.ok((await query())?.includes('declared-first'));
});

test('chat returns every callable declaration and settings expose one package switch', async t => {
  const agentId = 'menu';
  install(agentId, 'bundle', ['first', 'second']);
  t.mock.method(globalThis, 'fetch', (url: string) => listSkills(new NextRequest('http://localhost' + url)));
  const noop = () => {};
  let items: PopoverItem[] = [];
  let badge: CliBadge | null = null;
  const ref = createRef<ReturnType<typeof useSkillsPopover>>();
  function Menu() {
    const popover = useSkillsPopover({
      agentId, textareaRef: { current: { selectionStart: 1, focus: noop } as HTMLTextAreaElement },
      inputValue: '/', popoverMode: 'skill', popoverFilter: '', triggerPos: 0,
      setPopoverItems: value => { items = value; }, setCliBadge: value => { badge = value; },
      setInputValue: noop, setPopoverMode: noop, setPopoverFilter: noop, setSelectedIndex: noop,
      setTriggerPos: noop, closePopover: noop, onCompactTrigger: noop, onUndoTrigger: noop,
    });
    useImperativeHandle(ref, () => popover);
    return null;
  }
  const actFlag = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(createElement(Menu)); });
  t.after(async () => {
    await act(async () => renderer.unmount());
    if (actFlag) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actFlag);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  });
  const popover = ref.current;
  assert.ok(popover);
  const menu = async () => {
    await popover.handleInputChange('/');
    return items.filter(item => !item.action);
  };
  const entries = await menu();
  assert.deepEqual(entries.map(item => item.value), ['/first', '/second']);
  const { agentOptions } = await resolveAgentStreamConfig({
    agentId, sessionId: agentId, prompt: 'test', workingDirectory: process.env.ZERONE_DATA_DIR,
  }, new FileMemoryProvider(), () => {});
  const skillRegistry = SkillRegistry.fromDefinitions(agentOptions.agent!.capabilities!.skills!);
  const context = {
    cwd: root, agentId, services: new DefaultToolServices(), subprocessEnv: {},
    skillRegistry, resolvedSkills: skillRegistry.getUserInvocable(),
  };
  for (const entry of entries) {
    popover.insertItem(entry);
    const append = buildBadgeAppend(badge);
    const skill = append?.match(/"([^"]+)"/)?.[1];
    assert.equal(skill, entry.label);
    const result = await SkillTool.call({ skill }, context);
    assert.ok(!result.is_error, String(result.content));
  }
  const settings = await resolveSkills({ agentId, enabledOnly: true });
  assert.deepEqual(settings.map(s => s.name), ['bundle']);
  assert.ok(badge);
  const url = '/api/skills?agent_id=' + agentId;
  assert.ok(await verifySkillSelection(badge, url));
  await setEnabled(agentId, settings[0].settingKey, false);
  assert.ok(!await verifySkillSelection(badge, url));
  assert.deepEqual(await menu(), []);
});

test('legacy shared keys cannot grant an expert or erase an explicit disable', async () => {
  const pkg = 'legacy-bundle';
  const agentId = 'legacy-unbound';
  const bound = 'legacy-bound';
  install(agentId, pkg, ['legacy-expert'], true);
  saveAgentConfigs([{ id: agentId, config: {} }, { id: bound, config: { defaultSkills: [pkg] } }]);
  addAgentSkill(bound, pkg, false);
  const dir = path.join(os.homedir(), '.agents', 'skills', pkg);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${pkg}\ndescription: Local\n---\nBody`, { flag: 'wx' });

  const settings = (await resolveSkills({ agentId })).filter(s => s.name === pkg);
  const cloud = settings.find(s => s.isCloud)!;
  assert.notEqual(cloud.settingKey, pkg);
  assert.equal(cloud.enabled, false);
  assert.equal(settings.find(s => !s.isCloud)?.enabled, true);
  upsertCloudSkill(pkg, 'update', 'expert');
  const updated = (await resolveSkills({ agentId: bound })).find(s => s.name === pkg && s.isCloud);
  assert.equal(updated?.settingKey, cloud.settingKey);
  assert.equal(updated?.enabled, false);
  await setEnabled(bound, cloud.settingKey, true);
  const menu = await resolveSkills({ agentId: bound, view: 'invocation', enabledOnly: true });
  assert.ok(menu.some(s => s.name === 'legacy-expert'));
  // Local non-expert namesake remains enabled by default after #301.
  assert.ok(menu.some(s => s.name === pkg));
});
