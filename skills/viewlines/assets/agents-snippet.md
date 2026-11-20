<!-- BEGIN:viewlines-agent-rules -->

## Images

This site's images load through viewlines. Before adding, changing or styling an image, read
`node_modules/@webflow/viewlines/skills/viewlines/SKILL.md` and follow it. Every load of a URL keeps one
CORS mode; the LCP image keeps a real `src` in the HTML and stays out of the queue; a priority is
given only where the layout knows the image's place; and a texture comes from an `<img>`, never
from `fetch()`.

<!-- END:viewlines-agent-rules -->
