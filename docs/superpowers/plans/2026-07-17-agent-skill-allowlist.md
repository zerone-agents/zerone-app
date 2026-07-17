# Agent Skill Allowlist Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `agent_skills.enabled` the single source of truth for both Agent and sub-Agent skill allowlists.

**Architecture:** Activation initializes missing `agent_skills` records without overwriting existing user choices. Runtime configuration derives `allowedSkills` exclusively from enabled records and supplies a non-matching sentinel when none are enabled because the SDK interprets an empty allowlist as unrestricted.

**Tech Stack:** Next.js route handlers, SQLite, Electron SDK integration, node:test.

## Global Constraints

- `defaultSkills` is only the remote binding/download declaration, never a runtime allowlist fallback.
- Newly initialized bindings are enabled, but a pre-existing disabled record remains disabled.
- Community and custom installed skills are initialized for activated Agents; expert skills are initialized only for their bound Agents.
- Main Agents and sub-Agents use the same allowlist rule.

---

### Task 1: Initialize missing per-Agent skill state

**Files:**
- Create: `src/app/api/agents/[id]/initialize-skills/route.ts`
- Modify: `src/lib/agent-activation.ts`
- Modify: `src/hooks/useAgentActivation.ts`
- Test: `src/__tests__/unit/agent-activation.test.ts`

- [ ] **Step 1:** Add a failing test that activation invokes the initializer after persisting Agent configuration.
- [ ] **Step 2:** Add an initializer route that adds missing bound skills and installed non-expert skills with `addAgentSkill`, preserving existing rows via `INSERT OR IGNORE`.
- [ ] **Step 3:** Invoke the route after activation persistence from both standard and startup activation paths.
- [ ] **Step 4:** Run the activation unit test.

### Task 2: Remove `defaultSkills` as runtime fallback

**Files:**
- Modify: `src/lib/skill-resolver.ts`
- Modify: `src/lib/agent-client/resolve-config.ts`
- Test: `src/__tests__/unit/agent-skill-allowlist.test.ts`

- [ ] **Step 1:** Add a failing test for a non-empty sentinel when no skills are enabled.
- [ ] **Step 2:** Export the sentinel and derive both main-Agent and sub-Agent allowlists only from `resolveSkills({ enabledOnly: true })`.
- [ ] **Step 3:** Remove all `defaultSkills` runtime fallback branches.
- [ ] **Step 4:** Run typecheck and all unit tests.
