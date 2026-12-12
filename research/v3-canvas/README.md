# v3-canvas research: Brody's brief for FounderOS 2.2

This folder holds the research behind `spec/v3/SPEC.md`. The brief is below, word for word, followed by the rulings Brody gave on 2026-12-10.

## The brief (2026-12-10)

> The idea is as such: The main page which is Work i think it should be called or space or something should be the same concept as the miosa canvas where it's a massive infinite canvas with the conductor agent at the bottom you can chat with and dispatch agents to go do stuff. read the docs thoroughly to see if you can hunt down all functionality without cllicking around yourself. You can do things like have multiple agents at once working on different widgets, open terminal widgets, browsers, open canvases, open videos that you're working on, whatsapp chats, sandboxes or virtual machines, tables and databases, literally anything that a person would use in their workflow. The key is to have the desktops accessible like this and smart arranging and snapping windows that are movable and resizable to anywhere you want. i want the UI to look like miosa clone here. in the scaffold we need to think about logic and getting this to work. the most important part is once this is hosted properly we need to make it so same as miosa there's a share link at the top so someone can be in my multiplayer workspace and i can see their mouse live clicking around. it's a simple share link but we need to make sure it works is secure and doesn't break or isn't laggy. and each individual window i can also share so they can only see inside that window if i so choose. and a way where editing videos with things like remotion hyperframes blender etc. i can open a video widget and see a mini timeline under the video that i can make quick cuts to or open the content window for revisions notes, etc. similar to how i have it in my studio. and i can expand it into a full timeline that lays out all the layers of the video edits that remotion ads if i want manual control. this one needs your research to see if this is possible without breaking at scale. 
> 
> Part 2 widget 2 on the left is going to be terminals. basically a paradev clone, and exactly as roberto has it here. i want a full paradev build out (it's open source so you can go look at the architecture here) and i love miosa's ui. i also need an import from orca or paradev button that somehow is going to get all my projects from there and pull them in here. 
> 
> Next widget will be Optimal engine that's the entire company database with the fancy node tree. i want to double down on making the node tree look 10x better and get much more grok bot like looking spherical creatures maybe do the ^^ eyes on coloured perfectly spherical creatures for them and the conductor agent will have one and all agents. i want this node tree to look much much better and unique and interesting with better animations. go hard here. 
> 
> The following widget will be agents, where you can see the grokbot looking agents you can communicate with. the one you mainly communicate with is the main conductor that will direct and orchestrate all other agents. 
> 
> Then finally under this will be apps, which will have a drop down into the pre existing modules like studio, etc all those ones. this is where they will live because all future additional modules will go here and people can add their own. 
> 
> On the top bar you can have different views similar to miosa. I want this fully scaffolded out so we nail everything that needs to go in the spec or things that the spec needs to research and refine etc.

## Later the same day

On the Brain, after the SkillTree teardown:

> as for the skilltree thing for the optimal engine, go research skilltreeos.ai and look at their design thoroughly and the animations around it. i don't want cute, i want tactical and professional and extremely clean and memorable

## Rulings on the scaffold (2026-12-10)

- **Hosting:** "this is just the open source platform so it won't be hosted yet. what muhammad built is what we are using for hosting and that's what will be long term built off of." (SPEC D40)
- **Multiplayer:** build it in full, and prove it locally. (D41)
- **Muhammad's stack:** not sure, so 2.2 uses portable contracts. (D42)
- **Look:** a Glass app, with the Brain in Instrument. (D43)
- **Agents:** keep the `^^` creatures. (D44)
- **Local harnesses:** yes, operator-only. (D45)

## Files

| File | Topic |
|---|---|
| `01-miosa-canvas.md` | MIOSA's Space, cards and conductor |
| `02-terminals-paradev.md` | The Paradev licence and architecture, and the import |
| `03-multiplayer-and-canvas.md` | Sync, sharing and the canvas engine |
| `04-video-widget.md` | The video window and timeline |
| `05-brain-and-creatures.md` | The creatures and the Brain engine |
| `06-skilltree-design.md` (frames in `06-skilltree/`) | The SkillTree teardown and the Instrument direction |
