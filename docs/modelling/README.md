# The modelling skill

What agents are taught about modelling in 3js Studio, written as Markdown.
- [SKILL.md](SKILL.md): the rules, which are always loaded, and an index of technique notes.
- [notes/](notes/): one note per feature.
- [categories.md](categories.md): the notes grouped by kind of object.

A note marked measured rests on a trial: each way of building the feature tried side by side, with its scripts, pictures
and draw time. The trials themselves are kept outside this folder; a note states what its trial found.

## Who keeps it

A curator agent keeps it. Fresh agents build the showcase's models from this skill; the curator reads their
runs, tries a technique in isolation and measures it, and corrects the notes. A note moves from untested to measured
only with a trial behind it.

## How the skill changes

- **The rules in SKILL.md change only on the owner's word.** The curator may propose a change, citing the run that
  shows the need; the owner decides. Each rule's change is dated.
- **The notes hold facts with evidence, nothing else.** Each line rests on one of: the studio itself (`script_reference`,
  a tool's description), a measured trial, or a run's finding. A new fact
  replaces the line it contradicts.
- **Briefs come from [brief-template.md](brief-template.md),** filled in. A correction from
  the person directing a run goes to the agent in their words, then into the skill by the two rules above.
- **A host app's brief carries the app's facts only** (the cooker version, material naming, paths) and point here for method.
- **Review:** the skill is in git; `git diff docs/modelling` shows every change.

## How this takes shape later

- **Served by the page.** The studio's MCP serves the skill as a prompt or resource, the way `script_reference` serves
  the API. An agent gets the rules on connecting and looks a note up by feature. Not built yet: today the files are
  read from this folder.
- **A skill file.** The same source exported as a skill file (rules plus index, notes alongside), for agents that load
  skills rather than an MCP prompt.
- **Feedback from users' agents, opt-in.** An agent using the skill offers to send what it couldn't do and what it had
  to work out (no reference images, no scene unless its person agrees) to an endpoint of ours. That becomes the
  curator's input from outside the showcase. Not built: what is sent and where, and how a person agrees, are still
  open.
