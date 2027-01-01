# The modelling skill

What agents are taught about modelling in 3js Studio, written as Markdown.
- [SKILL.md](SKILL.md): the rules, which are always loaded, and an index of technique notes.
- [notes/](notes/): one note per feature.
- [categories.md](categories.md): the notes grouped by kind of object.

A note marked measured rests on a trial: each way of building the feature tried side by side, with its scripts, pictures
and draw time. The trials themselves are kept outside this folder; a note states what its trial found.

## How an agent gets it

An agent connected to the studio has it with nothing installed, as a skill or through the tool `modelling_guide`
([scripting.md](../scripting.md), "For agents"). SKILL.md, categories.md and the notes are served, straight from this folder;
this file and the brief template are not. So what those files say is read by strangers' agents: write facts about the studio, with
no names of people, projects, sessions or folders. SKILL.md's frontmatter is what a client shows before loading it: its `description` says
when to. This folder is also a skill as it stands, for a client that loads them from disk.
