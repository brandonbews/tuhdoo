// llms.txt (https://llmstxt.org): a machine-readable index of the site for
// agents and LLM crawlers. Built from the same nav config and frontmatter as
// the human site, so it cannot drift from the published docs. Written to
// dist/llms.txt at build time.
import type { APIRoute } from "astro";
import { readFrontmatter } from "../lib/docs";
import { docsNav, routeFor } from "../lib/nav";
import { ORIGIN } from "../lib/site";

export const GET: APIRoute = () => {
  const docLines = docsNav.map((entry) => {
    const { description } = readFrontmatter(entry.file);
    return `- [${entry.title}](${ORIGIN}${routeFor(entry)}): ${description}`;
  });

  const body = [
    "# tuhdoo",
    "",
    "> tuhdoo is a local-first task tracker and MCP daemon for coding agents and humans. One lightweight Rust daemon manages all repositories, exposes a single global Streamable HTTP MCP endpoint (/mcp), embeds an optional Web App, and stores per-entity HLC JSON inside a hidden Git ref (refs/tuhdoo/data) synced over your existing Git remote.",
    "",
    "Agents connect once globally and use nine focused MCP tools (manage_repo, list_epics, get_epic, upsert_epic, list_tasks, get_task, create_task, update_task, add_note) to auto-onboard repos and worktrees, keep living Markdown specs in Epics, claim tasks atomically via CAS, and sync without floating repo markdown files.",
    "",
    "The full documentation is concatenated in [llms-full.txt](" +
      `${ORIGIN}/llms-full.txt); the markdown source of every page lives in ` +
      "the repo at https://github.com/brandonbews/tuhdoo/tree/main/docs.",
    "",
    "## Docs",
    "",
    ...docLines,
    "",
  ].join("\n");

  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
};
