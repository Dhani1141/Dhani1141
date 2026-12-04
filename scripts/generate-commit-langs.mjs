import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";

function localGhToken() {
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const LOGIN = process.env.LOGIN || "Dhani1141";
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || localGhToken();

if (!TOKEN) {
  console.error("GH_TOKEN, GITHUB_TOKEN, or an authenticated gh CLI session is required.");
  process.exit(1);
}

const HEADERS = {
  Authorization: `bearer ${TOKEN}`,
  Accept: "application/vnd.github+json",
  "User-Agent": "commit-langs-generator",
};

// Source code extensions only (exclude markdown/svg noise so real code shines)
const EXT = {
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JavaScript",
  py: "Python",
  ipynb: "Jupyter",
  php: "PHP",
  blade: "Blade",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "SCSS",
  sass: "SCSS",
  vue: "Vue",
  svelte: "Svelte",
  java: "Java",
  kt: "Kotlin",
  dart: "Dart",
  go: "Go",
  rs: "Rust",
  c: "C",
  h: "C",
  cpp: "C++",
  hpp: "C++",
  cs: "C#",
  sql: "SQL",
  sh: "Shell",
  bash: "Shell",
  ps1: "PowerShell",
  ino: "Arduino",
  sol: "Solidity",
};

const SKIP = [
  /(^|\/)vendor\//i,
  /(^|\/)node_modules\//i,
  /(^|\/)dist\//i,
  /(^|\/)build\//i,
  /(^|\/)\.next\//i,
  /(^|\/)public\/(build|hot)\//i,
  /\.min\.(js|css)$/i,
  /-lock\.(json|yaml)$/i,
  /(^|\/)package-lock\.json$/i,
  /(^|\/)pnpm-lock\.yaml$/i,
  /(^|\/)composer\.lock$/i,
  /(^|\/)yarn\.lock$/i,
  /(^|\/)\.git/i,
  /(^|\/)profile-3d-contrib\//i,
  /\.svg$/i,
  /\.md$/i,
];

async function api(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers: HEADERS });
  if (res.status === 404 || res.status === 409) return null;
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}: ${await res.text()}`);
  return res.json();
}

async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

async function listOwnedRepos() {
  const q = `
  query ($login: String!, $cursor: String) {
    user(login: $login) {
      repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false) {
        pageInfo { hasNextPage endCursor }
        nodes { name owner { login } pushedAt }
      }
    }
  }`;

  const out = [];
  let cursor = null;
  do {
    const data = await graphql(q, { login: LOGIN, cursor });
    const r = data.user.repositories;
    out.push(...r.nodes);
    cursor = r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null;
  } while (cursor);

  return out.filter((r) => r.name.toLowerCase() !== LOGIN.toLowerCase());
}

async function collectWindow(allRepos, days) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const touchedRepos = allRepos.filter((r) => r.pushedAt && r.pushedAt >= since);

  const lines = new Map();
  let commitCount = 0;
  let activeRepoCount = 0;

  for (const repo of touchedRepos) {
    const slug = `${repo.owner.login}/${repo.name}`;
    // Omit ?author= filter so commits with custom local git emails are still counted
    const commits = await api(`/repos/${slug}/commits?since=${since}&per_page=100`);
    if (!commits || !commits.length) continue;

    let repoHadUserCommits = false;
    for (const item of commits) {
      const authorName = item.commit?.author?.name || "";
      const committerName = item.commit?.committer?.name || "";
      const loginName = item.author?.login || "";
      if (
        authorName.includes("[bot]") ||
        committerName.includes("[bot]") ||
        loginName.includes("[bot]")
      ) {
        continue;
      }

      const detail = await api(`/repos/${slug}/commits/${item.sha}`);
      if (!detail || !detail.files) continue;

      repoHadUserCommits = true;
      commitCount++;

      for (const file of detail.files) {
        if (SKIP.some((re) => re.test(file.filename))) continue;
        const ext = file.filename.split(".").pop().toLowerCase();
        const lang = EXT[ext];
        if (!lang) continue;
        const touched = (file.additions || 0) + (file.deletions || 0);
        if (touched > 0) {
          lines.set(lang, (lines.get(lang) || 0) + touched);
        }
      }
    }

    if (repoHadUserCommits) activeRepoCount++;
  }

  const total = [...lines.values()].reduce((a, b) => a + b, 0);
  const top = [...lines.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, n]) => ({ name, lines: n, pct: total ? (n / total) * 100 : 0 }));

  return { days, top, total, commitCount, repos: activeRepoCount };
}

async function collectAdaptive() {
  const allRepos = await listOwnedRepos();
  const windows = [30, 90, 180];
  let result = null;

  for (const days of windows) {
    result = await collectWindow(allRepos, days);
    if (result.total >= 50) break;
  }

  return result;
}

const COLORS = ["#06B6D4", "#6366F1", "#8B5CF6", "#10B981", "#F59E0B", "#22D3EE"];

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c])
  );

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

function render(d) {
  const W = 1000;
  const rows = d.top.length || 1;
  const H = 122 + rows * 38;
  const barX = 310;
  const barW = 470;

  const bars = d.top
    .map((lang, i) => {
      const y = 100 + i * 38;
      const w = Math.max(4, (lang.pct / 100) * barW);
      const color = COLORS[i % COLORS.length];
      return `
    <g opacity="0">
      <animate attributeName="opacity" values="0;1" dur="0.45s" begin="${0.1 + i * 0.08}s" fill="freeze"/>
      <text x="56" y="${y + 13}" font-family="'Inter', 'Segoe UI', system-ui, sans-serif" font-size="14" font-weight="600" fill="#F8FAFC">${esc(lang.name)}</text>
      <text x="${barX - 24}" y="${y + 13}" text-anchor="end" font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace" font-size="12" fill="#94A3B8">${fmt(lang.lines)} lines</text>
      <rect x="${barX}" y="${y + 2}" width="${barW}" height="12" rx="6" fill="#1E293B"/>
      <rect x="${barX}" y="${y + 2}" width="0" height="12" rx="6" fill="${color}">
        <animate attributeName="width" from="0" to="${w.toFixed(2)}" dur="1.0s" begin="${0.1 + i * 0.08}s"
                 fill="freeze" calcMode="spline" keySplines="0.2 0.7 0.3 1"/>
      </rect>
      <text x="${barX + barW + 20}" y="${y + 13}" font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace" font-size="12.5" font-weight="600" fill="${color}">${lang.pct.toFixed(1)}%</text>
    </g>`;
    })
    .join("");

  const empty = `
    <text x="56" y="114" font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace" font-size="13.5" fill="#94A3B8">No source-code commits detected in the last ${d.days} days.</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" role="img" aria-label="Source code written and shipped in the last ${d.days} days">
  <title>Code Written &amp; Shipped · Last ${d.days} Days</title>
  <defs>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#06B6D4"/>
      <stop offset="50%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#8B5CF6"/>
    </linearGradient>
    <clipPath id="card"><rect width="${W}" height="${H}" rx="16"/></clipPath>
  </defs>

  <g clip-path="url(#card)">
    <rect width="${W}" height="${H}" fill="#0D1117"/>
    <rect width="${W}" height="3" fill="url(#accent)"/>

    <text x="56" y="56" font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace" font-size="13" font-weight="700" fill="#94A3B8" letter-spacing="1.6">CODE WRITTEN &amp; SHIPPED · LAST ${d.days} DAYS</text>

    ${d.top.length ? bars : empty}

    <text x="56" y="${H - 24}" font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace" font-size="11" fill="#94A3B8">${fmt(
      d.commitCount
    )} commits · ${fmt(d.total)} lines of code changed across ${d.repos} active repos</text>
  </g>

  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="16" fill="none" stroke="#30363D" stroke-opacity="0.8"/>
</svg>
`;
}

const data = await collectAdaptive();
await mkdir("assets", { recursive: true });
await writeFile("assets/commit-langs.svg", render(data), "utf8");

console.log(
  `commit-langs.svg (${data.days}d) — ${data.commitCount} commits, ${data.total} lines across ${data.repos} repos, ` +
    `top: ${data.top.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(", ") || "none"}`
);
