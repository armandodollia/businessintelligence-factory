/**
 * What agents are told about social browsing. The agent-facing rules have one source, the social-browsing skill
 * (`.claude/skills/social-browsing/SKILL.md`, `ResourcePaths.socialSkill`): BIF runs have no skill tool, so its body
 * is compiled into the system prompt of every run that may browse social sites.
 */
import { readFileSync } from 'node:fs';
import { runtimePaths } from '../../runtime/paths.js';
import type { SocialSettings } from './settings.js';

/** The skill's text without its frontmatter (the `---` block of name and description). */
function socialSkillBody(): string {
  const text = readFileSync(runtimePaths().resources.socialSkill, 'utf8').replace(/\r\n/g, '\n');
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

/**
 * The social section of a social run's system prompt: the skill, the sites of this configuration, and that its rules
 * (read only above all) hold whatever the action policy allows elsewhere.
 */
export function socialPromptSection(settings: Pick<SocialSettings, 'sites'>): string {
  return [
    socialSkillBody(),
    `The social and community sites of this configuration (\`browser.social.sites\`, each with its subdomains): ${settings.sites.join(', ')}.`,
    'These rules come before the action policy above wherever the two differ: on these sites you only read, whatever the policy allows elsewhere.',
  ].join('\n\n');
}

/** Added to the task prompt of a social run started without the owner's Chrome (`reason`: why it is not connected). */
export function socialUnavailableNote(reason: string): string {
  return (
    `## Social browsing unavailable\nThe owner's Chrome is not connected (${reason}), so this run has no social browser tools. ` +
    "Do not read social sites with the research browser or any other tool. Finish the rest of the task and record the social part as not covered (\"owner's Chrome not connected\")."
  );
}
