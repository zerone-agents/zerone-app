/**
 * Unit tests for skill enablement cache and addAgentSkill logic.
 *
 * Run with: npx tsx --test src/__tests__/unit/skill-enablement-cache.test.ts
 *
 * Tests verify that:
 * 1. addAgentSkill restores cached enabled state before using default
 * 2. addAgentSkill preserves existing user settings (INSERT OR IGNORE)
 * 3. pruneStaleSkillsFromAllAgents saves enabled state to cache before deletion
 * 4. syncAgentSkills preserves cached state and falls back to default for new skills
 * 5. parseSkillFrontMatter extracts type field from front matter
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-skill-test-'));
process.env.YIONE_DATA_DIR = tmpDir;

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  getDb,
  closeDb,
  addAgentSkill,
  getAgentSkills,
  pruneStaleSkillsFromAllAgents,
  syncAgentSkills,
  setAgentSkillEnabled,
} = require('../../lib/db') as typeof import('../../lib/db');

const { parseSkillFrontMatter } = require('../../lib/skill-parser') as typeof import('../../lib/skill-parser');

describe('skill enablement cache', () => {
  beforeEach(() => {
    closeDb();
    const db = getDb();
    db.prepare('DELETE FROM agent_skills').run();
    db.prepare('DELETE FROM skill_enablement_cache').run();
  });

  afterEach(() => {
    closeDb();
  });

  // ── parseSkillFrontMatter ──

  it('parses type field from skill front matter', () => {
    const content = '---\nname: my-skill\ntype: expert\ndescription: A test skill\n---\n# Body';
    const meta = parseSkillFrontMatter(content);
    assert.equal(meta.name, 'my-skill');
    assert.equal(meta.type, 'expert');
    assert.equal(meta.description, 'A test skill');
  });

  it('returns undefined type when not present in front matter', () => {
    const content = '---\nname: my-skill\ndescription: A test skill\n---\n# Body';
    const meta = parseSkillFrontMatter(content);
    assert.equal(meta.name, 'my-skill');
    assert.equal(meta.type, undefined);
  });

  // ── addAgentSkill cache recovery ──

  it('restores cached enabled state when cache exists (update scenario)', () => {
    const db = getDb();
    // Simulate: skill was previously disabled, then deleted, now being re-added
    db.prepare(
      "INSERT INTO skill_enablement_cache (skill_name, agent_id, enabled, deleted_at) VALUES (?, ?, ?, datetime('now'))"
    ).run('skill-a', 'agent-1', 0);

    addAgentSkill('agent-1', 'skill-a', true); // default would be true, but cache says false

    const skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].skillName, 'skill-a');
    assert.equal(skills[0].enabled, false); // restored from cache
  });

  it('uses default enabled when no cache exists (fresh install)', () => {
    addAgentSkill('agent-1', 'skill-b', false);

    const skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].skillName, 'skill-b');
    assert.equal(skills[0].enabled, false); // uses default
  });

  it('uses default enabled=true when no cache and no default provided', () => {
    addAgentSkill('agent-1', 'skill-c');

    const skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].skillName, 'skill-c');
    assert.equal(skills[0].enabled, true);
  });

  it('preserves existing user setting when skill already in DB (INSERT OR IGNORE)', () => {
    // User manually disabled the skill
    addAgentSkill('agent-1', 'skill-d', true);
    setAgentSkillEnabled('agent-1', 'skill-d', false);

    // Now addAgentSkill is called again (e.g., during sync)
    addAgentSkill('agent-1', 'skill-d', true);

    const skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].enabled, false); // still disabled, not overwritten
  });

  // ── pruneStaleSkillsFromAllAgents cache preservation ──

  it('saves enabled state to cache before deleting stale skills', () => {
    const db = getDb();
    // Setup: agent has two skills, one will become stale
    addAgentSkill('agent-1', 'skill-keep', true);
    addAgentSkill('agent-1', 'skill-stale', false); // manually disabled

    // Verify initial state
    let skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 2);

    // Prune: only skill-keep is valid
    pruneStaleSkillsFromAllAgents(['skill-keep']);

    // skill-stale should be deleted from agent_skills
    skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].skillName, 'skill-keep');

    // But its enabled state should be cached
    const cacheRow = db.prepare(
      'SELECT enabled FROM skill_enablement_cache WHERE skill_name = ? AND agent_id = ?'
    ).get('skill-stale', 'agent-1') as { enabled: number } | undefined;

    assert.ok(cacheRow, 'stale skill should be cached');
    assert.equal(cacheRow.enabled, 0, 'cached enabled should match original (false)');
  });

  it('restores cached state after skill is re-added following prune', () => {
    const db = getDb();
    // Setup and prune
    addAgentSkill('agent-1', 'skill-x', true);
    setAgentSkillEnabled('agent-1', 'skill-x', false);
    pruneStaleSkillsFromAllAgents([]); // delete all, save to cache

    // Verify deleted
    let skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 0);

    // Re-add skill
    addAgentSkill('agent-1', 'skill-x', true); // default=true, but cache says false

    skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].enabled, false); // restored from cache
  });

  it('caches all skills when prune deletes everything (empty valid list)', () => {
    const db = getDb();
    addAgentSkill('agent-1', 'skill-1', true);
    addAgentSkill('agent-2', 'skill-2', false);

    pruneStaleSkillsFromAllAgents([]);

    const cache1 = db.prepare(
      'SELECT enabled FROM skill_enablement_cache WHERE skill_name = ? AND agent_id = ?'
    ).get('skill-1', 'agent-1') as { enabled: number } | undefined;
    const cache2 = db.prepare(
      'SELECT enabled FROM skill_enablement_cache WHERE skill_name = ? AND agent_id = ?'
    ).get('skill-2', 'agent-2') as { enabled: number } | undefined;

    assert.ok(cache1);
    assert.equal(cache1.enabled, 1);
    assert.ok(cache2);
    assert.equal(cache2.enabled, 0);
  });

  // ── syncAgentSkills cache preservation ──

  it('syncAgentSkills preserves cached enabled state for removed skills', () => {
    const db = getDb();
    addAgentSkill('agent-1', 'skill-old', false); // disabled by user
    addAgentSkill('agent-1', 'skill-keep', true);

    // Sync: remove skill-old, keep skill-keep
    syncAgentSkills('agent-1', ['skill-keep']);

    // skill-old should be cached
    const cacheRow = db.prepare(
      'SELECT enabled FROM skill_enablement_cache WHERE skill_name = ? AND agent_id = ?'
    ).get('skill-old', 'agent-1') as { enabled: number } | undefined;
    assert.ok(cacheRow);
    assert.equal(cacheRow.enabled, 0);

    // skill-keep should still be enabled
    const skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].enabled, true);
  });

  it('syncAgentSkills uses default enabled for new skills when no cache', () => {
    syncAgentSkills('agent-1', ['skill-new'], false); // default=false

    const skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].skillName, 'skill-new');
    assert.equal(skills[0].enabled, false);
  });

  it('syncAgentSkills restores cached state over default for re-added skills', () => {
    const db = getDb();
    // Setup: skill was disabled, then removed, cached
    addAgentSkill('agent-1', 'skill-readd', false);
    syncAgentSkills('agent-1', []); // removes skill-readd, caches it

    // Re-add with default=true, but cache says false
    syncAgentSkills('agent-1', ['skill-readd'], true);

    const skills = getAgentSkills('agent-1');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].enabled, false); // restored from cache, not default
  });

  it('cleanup test fixtures', () => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
