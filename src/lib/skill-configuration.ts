import fs from 'fs';
import os from 'os';
import path from 'path';

const SKILL_EXAMPLE = `---
name: example-skill
description: Use this skill when the task matches its specialized workflow.
---

# Example Skill

Follow the workflow described here.
`;

export function getSkillExamplePath(homeDir = os.homedir()): string {
  return path.join(homeDir, '.agents', 'SKILL.md.example');
}

export function ensureSkillExample(homeDir = os.homedir()): string {
  const examplePath = getSkillExamplePath(homeDir);
  fs.mkdirSync(path.dirname(examplePath), { recursive: true });
  if (!fs.existsSync(examplePath) || fs.readFileSync(examplePath, 'utf-8') !== SKILL_EXAMPLE) {
    fs.writeFileSync(examplePath, SKILL_EXAMPLE, 'utf-8');
  }
  return examplePath;
}

export function buildSkillConfigurationPromptBlock(cwd: string, homeDir = os.homedir()): string {
  return [
    '<skill_configuration>',
    `User skill directory: ${path.join(homeDir, '.agents', 'skills')}`,
    `Project skill directory: ${path.join(cwd, '.agents', 'skills')}`,
    `Skill example: ${getSkillExamplePath(homeDir)}. If absent, use this template:\n${SKILL_EXAMPLE}`,
    'Install each skill at SKILL_DIRECTORY/SKILL_NAME/SKILL.md, using the name from its frontmatter.',
    'Use the project directory for workspace-specific skills and the user directory for skills available across workspaces.',
    'Place referenced scripts, references, assets, and other bundled files alongside SKILL.md in the same skill directory.',
    '</skill_configuration>',
  ].join('\n');
}
